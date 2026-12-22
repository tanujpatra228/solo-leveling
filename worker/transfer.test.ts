/**
 * Moving an account between devices, end to end: the real store, repository and
 * sync client against the real Worker, on SQLite built from the real
 * migrations. "Devices" are one fake IndexedDB, captured and swapped.
 */
import 'fake-indexeddb/auto'
import { readFileSync, readdirSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker, { STATE_KINDS, type Env } from './index'
import { TRANSFER_TTL_MS } from './limits'
import { useApp } from '../src/app/state'
import { ACCOUNT_TABLES, db } from '../src/db/db'
import * as repo from '../src/db/repo'
import { runSync } from '../src/sync/client'
import { encodeLicenseKey, generateHunterSecret } from '../src/sync/identity'
import { parsePairing } from '../src/sync/transfer'

interface Statement {
  run: (...args: unknown[]) => unknown
  all: (...args: unknown[]) => unknown[]
}
interface Sqlite {
  exec: (sql: string) => void
  prepare: (sql: string) => Statement
}
// Vite does not know `node:sqlite` as a builtin and tries to bundle an import of it.
const { DatabaseSync } = (
  globalThis as unknown as { process: { getBuiltinModule: (id: string) => { DatabaseSync: new (p: string) => Sqlite } } }
).process.getBuiltinModule('node:sqlite')

let sqlite: Sqlite
let requests: { url: string; body: string }[]
let online: boolean

function d1(): Env['DB'] {
  const prepare = (sql: string) => {
    let args: unknown[] = []
    const statement = {
      bind: (...next: unknown[]) => ((args = next), statement),
      run: async () => sqlite.prepare(sql).run(...args),
      all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
      first: async () => sqlite.prepare(sql).all(...args)[0] ?? null,
    }
    return statement
  }
  const batch = async (statements: { run: () => Promise<unknown> }[]) => {
    sqlite.exec('BEGIN')
    for (const statement of statements) await statement.run()
    sqlite.exec('COMMIT')
  }
  return { prepare, batch } as unknown as Env['DB']
}

type Device = Map<string, unknown[]>
async function capture(): Promise<Device> {
  return new Map(await Promise.all(db.tables.map(async (t) => [t.name, await t.toArray()] as const)))
}
async function use(device: Device): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    for (const table of db.tables) {
      await table.clear()
      await table.bulkAdd(device.get(table.name) ?? [])
    }
  })
  await useApp.getState().load()
}
async function freshDevice(): Promise<void> {
  await repo.wipeEverything({ forgetIdentity: true })
  await useApp.getState().load()
}
async function awaken(hunterName: string): Promise<void> {
  await useApp.getState().completeAwakening({
    profile: {
      hunterName,
      sex: 'male',
      birthYear: 1995,
      heightCm: 178,
      unitPref: 'metric',
      trainingYears: 3,
      equipmentAccess: ['barbell', 'dumbbell', 'machine', 'cable', 'bench'],
    },
    bodyweightKg: 80,
  })
}
async function clearGate(): Promise<void> {
  await useApp.getState().startGate('ppl-monday-push-a')
  await useApp.getState().logSet({ exerciseId: 'incline-barbell-press', weight: 60, reps: 8 })
  await useApp.getState().finishGate()
}
async function transferLink(): Promise<string> {
  const result = await useApp.getState().startTransfer()
  if (!result.ok) throw new Error(result.message)
  return result.url
}
const open = (link: string) => useApp.getState().restoreAccount(parsePairing(link)!)
const sync = () => runSync(useApp.getState().identity!)
const account = async () => {
  const device = await capture()
  return Object.fromEntries(
    [...ACCOUNT_TABLES.filter((t) => t !== 'settings'), 'sessions', 'sets', 'bodyMetrics'].map((t) => [t, device.get(t)]),
  )
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').sort()) sqlite.exec(readFileSync(`migrations/${file}`, 'utf8'))
  requests = []
  online = true
  const env = { DB: d1(), ASSETS: {} } as unknown as Env
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('window', { location: { origin: 'https://app.test' } })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (!online) throw new TypeError('Failed to fetch')
    requests.push({ url, body: init.body as string })
    return worker.fetch(new Request(`https://app.test${url}`, init), env, {} as ExecutionContext)
  })
  await freshDevice()
})
afterEach(() => vi.unstubAllGlobals())

describe('opening a transfer link on a new phone', () => {
  it('brings the whole account over, with no Awakening Test', async () => {
    await awaken('Jinwoo')
    await clearGate()
    await repo.updateProgress({ gold: 1234, towerFloorCleared: 2 })
    await repo.saveAllocation({ STR: 4, VIT: 2, AGI: 0, INT: 3, PER: 0 })
    await repo.addTitle({ id: 't1', name: 'Wolf Slayer', description: 'd', earnedAt: 1 })
    await repo.declareAbsence('2026-01-01', 'travel')
    const link = await transferLink()
    const before = await account()
    const xp = useApp.getState().projection!.player.xp

    await freshDevice()
    expect(await open(link)).toEqual({ ok: true })

    expect(await account()).toEqual(before)
    await useApp.getState().load()
    expect(useApp.getState().profile?.hunterName).toBe('Jinwoo')
    expect(useApp.getState().projection!.player.xp).toBe(xp)
    expect(useApp.getState().settings.syncEnabled).toBe(true)
    expect(useApp.getState().routines).toHaveLength(6)
  })

  it('sends more than 500 rows in one go', async () => {
    await awaken('Jinwoo')
    const session = await repo.startSession({ routineId: null, at: 1_000_000_000 })
    await db.sets.bulkAdd(
      Array.from({ length: 620 }, (_, i) => ({
        id: `set-${i}`,
        sessionId: session.id,
        exerciseId: 'leg-press',
        order: i,
        weight: 100,
        reps: 10,
        isWarmup: false,
        completedAt: 1_000_000_000 + i,
      })),
    )
    await repo.endSession(session.id, 1_000_000_001)
    const link = await transferLink()

    await freshDevice()
    await open(link)
    expect(await db.sets.count()).toBe(620)
  })

  it('works once, and only until it expires', async () => {
    await awaken('Jinwoo')
    const used = await transferLink()
    const phone = await capture()
    await freshDevice()
    await open(used)
    await freshDevice()
    expect(await open(used)).toMatchObject({ ok: false })
    expect(useApp.getState().profile).toBeNull()

    await use(phone)
    const late = await transferLink()
    await freshDevice()
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + TRANSFER_TTL_MS + 1000)
    expect(await open(late)).toMatchObject({ ok: false })
    vi.restoreAllMocks()
  })

  it('never puts the permanent key in the link or in the stored code', async () => {
    await awaken('Jinwoo')
    const link = await transferLink()
    const { licenseKey, secret } = useApp.getState().identity!
    const hex = [...secret].map((b) => b.toString(16).padStart(2, '0')).join('')
    expect(link).toMatch(/^https:\/\/app\.test\/#pair=[0-9A-Z]{24}$/)
    expect(link).not.toContain(licenseKey)
    const stored = requests.find((r) => r.url === '/api/transfer')!.body
    expect(stored).not.toContain(hex)
    expect(stored).not.toContain(link.split('=')[1]!)
  })

  it('changes nothing when the download fails, and the same code can be tried again', async () => {
    await awaken('Jinwoo')
    const link = await transferLink()
    await freshDevice()
    const request = parsePairing(link)!
    const untouched = await capture()

    const send = globalThis.fetch
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url === '/api/sync') throw new TypeError('Failed to fetch')
      return send(url, init)
    })
    expect(await useApp.getState().restoreAccount(request)).toMatchObject({ ok: false })
    expect(await capture()).toEqual(untouched)

    vi.stubGlobal('fetch', send)
    expect(await useApp.getState().restoreAccount(request)).toEqual({ ok: true })
  })

  it('refuses to make a code it could not upload the account for', async () => {
    await awaken('Jinwoo')
    online = false
    expect(await useApp.getState().startTransfer()).toMatchObject({ ok: false })
  })

  it('on a phone with its own hunter, takes the account and keeps the workouts', async () => {
    await awaken('Jinwoo')
    await clearGate()
    const link = await transferLink()
    const first = await capture()

    await freshDevice()
    await awaken('Someone')
    await clearGate()
    await repo.addTitle({ id: 'mine', name: 'm', description: 'd', earnedAt: 1 })
    await open(link)
    expect((await repo.getProfile())?.hunterName).toBe('Jinwoo')
    expect(await db.titles.get('mine')).toBeUndefined()
    expect(await db.sessions.count()).toBe(2)

    // The kept workout reaches the account's other phone.
    await useApp.getState().load()
    await sync()
    await use(first)
    await sync()
    expect(await db.sessions.count()).toBe(2)
  })

  it('says so when there is no account behind an old-style key', async () => {
    const key = encodeLicenseKey(generateHunterSecret())
    const result = await useApp.getState().restoreAccount({ kind: 'key', key })
    expect(result).toMatchObject({ ok: false })
    expect(useApp.getState().identity?.licenseKey).not.toBe(key)
  })
})

describe('two phones on one account', () => {
  async function pair(): Promise<{ old: Device; fresh: Device }> {
    await awaken('Jinwoo')
    const link = await transferLink()
    const old = await capture()
    await freshDevice()
    await open(link)
    return { old, fresh: await capture() }
  }

  it('the newer change wins over one made on a stale copy', async () => {
    const { old, fresh } = await pair()
    await use(fresh)
    await repo.updateProgress({ gold: 900 })
    expect((await sync()).ok).toBe(true)

    await use(old)
    await repo.updateProgress({ gold: 1 })
    await sync()
    expect((await repo.getProgress()).gold).toBe(900)

    // Now up to date, so its next change is accepted.
    await repo.updateProgress({ gold: 950 })
    await sync()
    await use(fresh)
    await sync()
    expect((await repo.getProgress()).gold).toBe(950)
  })

  it('a change made while a sync is in flight is not lost', async () => {
    await pair()
    await repo.updateProgress({ gold: 10 })
    const send = globalThis.fetch
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const response = await send(url, init)
      await repo.updateProgress({ gold: 20 })
      vi.stubGlobal('fetch', send)
      return response
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    await sync()
    expect((await repo.getProgress()).gold).toBe(20)
    await sync()
    const stored = sqlite.prepare(`SELECT payload FROM account_state WHERE kind = 'progress'`).all() as { payload: string }[]
    expect(JSON.parse(stored[0]!.payload)).toMatchObject({ gold: 20 })
  })

  it('keeps settings that belong to the device', async () => {
    const { old, fresh } = await pair()
    await use(fresh)
    await repo.saveSettings({ pushEnabled: true, dismissedAdvisories: ['x'] })
    await sync()
    await use(old)
    await sync()
    expect(await repo.getSettings()).toMatchObject({ pushEnabled: false, dismissedAdvisories: ['x'] })
  })

  it('a phone that never shared its account sends only the log', async () => {
    await awaken('Jinwoo')
    await sync()
    expect(sqlite.prepare('SELECT * FROM account_state').all()).toHaveLength(0)
    expect(sqlite.prepare('SELECT * FROM events').all()).toHaveLength(1)
  })
})

describe('a gate that was in progress during a sync', () => {
  it('is not sent until it ends, and never if it is abandoned', async () => {
    await awaken('Jinwoo')
    await useApp.getState().startGate('ppl-monday-push-a')
    await useApp.getState().logSet({ exerciseId: 'incline-barbell-press', weight: 60, reps: 8 })
    await sync()
    const kinds = () => (sqlite.prepare('SELECT kind FROM events ORDER BY kind').all() as { kind: string }[]).map((r) => r.kind)
    expect(kinds()).toEqual(['bodyMetric'])

    await useApp.getState().finishGate()
    await sync()
    expect(kinds()).toEqual(['bodyMetric', 'session', 'set'])
  })

  it('that an older version left open on the server is corrected, there and on the other phone', async () => {
    await awaken('Jinwoo')
    await clearGate()
    const session = useApp.getState().sessions[0]!
    const { licenseKey, secret } = useApp.getState().identity!
    const old = { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${licenseKey}` } }
    const openCopy = { id: session.id, json: JSON.stringify({ ...session, endedAt: null }) }
    await fetch('/api/sync', { ...old, body: JSON.stringify({ since: 0, changes: { sessions: [openCopy] } }) })
    const first = await capture()

    // The other phone had already pulled the open copy, past which its cursor sits.
    await freshDevice()
    await db.identity.put({ id: 'self', secret, createdAt: 1 })
    await db.sessions.put({ ...session, endedAt: null })
    await repo.saveSyncState({ lastServerSeq: 1 })
    const second = await capture()

    await use(first)
    await sync()
    await use(second)
    await sync()
    expect((await db.sessions.get(session.id))?.endedAt).toBe(session.endedAt)

    // An open copy arriving late never replaces the finished one.
    await fetch('/api/sync', { ...old, body: JSON.stringify({ since: 0, changes: { sessions: [openCopy] } }) })
    const stored = sqlite.prepare(`SELECT payload FROM events WHERE kind = 'session'`).all() as { payload: string }[]
    expect(stored.map((r) => JSON.parse(r.payload).endedAt)).toEqual([session.endedAt])
  })
})

describe('forgetting the mirror', () => {
  it('removes the account and any live code with it', async () => {
    await awaken('Jinwoo')
    await transferLink()
    expect(await useApp.getState().forgetMirror()).toBe(true)
    for (const table of ['events', 'account_state', 'transfers', 'hunters']) {
      expect(sqlite.prepare(`SELECT * FROM ${table}`).all(), table).toHaveLength(0)
    }
  })
})

describe('parsePairing', () => {
  const key = encodeLicenseKey(generateHunterSecret())
  it('reads the link, the bare hash, and the older QR', () => {
    expect(parsePairing(`https://app.test/#pair=${key}`)).toEqual({ kind: 'code', code: key })
    expect(parsePairing(`#pair=${key}`)).toEqual({ kind: 'code', code: key })
    expect(parsePairing(`hunter-license:${key}`)).toEqual({ kind: 'key', key })
  })
  it('refuses anything else', () => {
    for (const raw of ['', '#', 'https://example.com', '#pair=short', 'hunter-license:nope']) expect(parsePairing(raw)).toBeNull()
  })
})

it('the client and the Worker agree on what an account is made of', () => {
  expect([...STATE_KINDS]).toEqual([...ACCOUNT_TABLES])
})
