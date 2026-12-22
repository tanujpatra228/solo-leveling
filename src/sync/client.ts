/**
 * The sync client.
 *
 * Sync is a background convenience, never a dependency. Nothing here is on the
 * critical path of logging a set: every call is fire-and-forget from the
 * caller's point of view, failures are recorded and swallowed rather than
 * surfaced as errors, and the app is fully functional with this module never
 * succeeding once.
 *
 * Two things travel. The log is append-only, so it hardly conflicts. The rest
 * of the account (profile, quests, gold and so on) changes in place, so each
 * row goes up with the version it replaces and the server refuses a stale one.
 * It is only shared once a transfer QR has been shown or used on this device.
 * Level, XP, stats and rank are never sent: each device recomputes them.
 */
import * as z from 'zod'
import {
  applyRemoteRows,
  applyRemoteState,
  clearOutboxEntries,
  collectPendingRows,
  enqueueWholeLog,
  getSyncState,
  saveSyncState,
  type PendingRow,
  type RemoteStateRow,
} from '../db/repo'
import { ACCOUNT_TABLES, type SyncState } from '../db/db'
import { toDayKey } from '../domain/time'
import type { Identity } from './identity'

/**
 * Matches the Worker's own cap, so a request is never rejected for size.
 * Exported so `worker/limits.test.ts` can assert the two never drift apart.
 */
export const MAX_ROWS_PER_REQUEST = 200

/** Stops a runaway loop if the server keeps saying there is more. */
const MAX_ROUNDS_PER_RUN = 20

/**
 * A client-side ceiling on requests per day, well above the ~50/day a normal
 * training day costs but far under the Worker's 100,000/day free-plan limit
 * (F5). The gap between "normal" and "the platform's own cap" is wide enough
 * that a retry-loop or coalescing bug could burn through it for a while
 * before anyone notices; this stops the client rather than the platform.
 */
export const DAILY_REQUEST_CAP = 300

const SyncResponseSchema = z.object({
  seq: z.number().int().nonnegative(),
  /** Rows the Worker received in this request, not rows it applied — a retry
   *  of already-mirrored rows still reports the count offered. Kept only as a
   *  cross-check; `pushed` below is counted from what this device sent. */
  received: z.number().int().nonnegative(),
  rows: z.object({
    sessions: z.array(z.unknown()).default([]),
    sets: z.array(z.unknown()).default([]),
    bodyMetrics: z.array(z.unknown()).default([]),
  }),
  hasMore: z.boolean().default(false),
  state: z
    .object({
      seq: z.number().int().nonnegative(),
      hasMore: z.boolean(),
      rows: z.array(
        z.object({
          seq: z.number().int().positive(),
          kind: z.enum(ACCOUNT_TABLES),
          id: z.string(),
          row: z.unknown(),
        }),
      ),
    })
    .optional(),
})
type SyncResponse = z.infer<typeof SyncResponseSchema>

export interface SyncOutcome {
  ok: boolean
  pushed: number
  pulled: number
  seq: number
  /** Present when sync did not complete. Shown as a quiet status, not an error. */
  message?: string
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

type Exchange = { ok: true; data: SyncResponse } | { ok: false; message: string; lastError: string }

async function exchange(identity: Identity, baseUrl: string, body: unknown): Promise<Exchange> {
  const response = await fetch(`${baseUrl}/api/sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${identity.licenseKey}`,
    },
    body: JSON.stringify(body),
  })
  const failed = (lastError: string, message = lastError): Exchange => ({ ok: false, message, lastError })
  if (response.status === 401) return failed('The mirror rejected this Hunter License Key.')
  if (response.status === 429) return failed('Rate limited by the mirror.', 'Rate limited. Will retry later.')
  if (!response.ok) return failed(`Mirror returned ${response.status}.`, `The mirror returned ${response.status}.`)

  const parsed = SyncResponseSchema.safeParse(await response.json())
  if (!parsed.success) return failed('Unreadable response from the mirror.', 'The mirror sent something unreadable.')
  return { ok: true, data: parsed.data }
}

/** What one batch of pending rows looks like on the wire. */
function toWire(rows: readonly PendingRow[]) {
  const log = (table: PendingRow['table']) =>
    rows.filter((row) => row.table === table).map(({ id, json }) => ({ id, json }))
  return {
    changes: { sessions: log('sessions'), sets: log('sets'), bodyMetrics: log('bodyMetrics') },
    state: rows
      .filter((row) => (ACCOUNT_TABLES as readonly string[]).includes(row.table))
      .map(({ table, id, json, base }) => ({ kind: table, id, json, base })),
  }
}

let lastRun: Promise<unknown> = Promise.resolve()

/** Runs `work` once any sync in progress is done, and holds later ones back until it finishes. */
export function whileNotSyncing<T>(work: () => Promise<T>): Promise<T> {
  const run = lastRun.then(work)
  lastRun = run.catch(() => undefined)
  return run
}

/**
 * One sync run: push everything waiting, then pull anything newer than the
 * stored cursors. Returns an outcome rather than throwing, because a failed
 * sync is a normal state in a gym basement and not an exceptional one.
 *
 * Runs queue behind each other. Two at once would push the same rows from the
 * same version and each read the other's write as a conflict.
 */
export function runSync(identity: Identity, baseUrl = ''): Promise<SyncOutcome> {
  return whileNotSyncing(() => syncOnce(identity, baseUrl))
}

async function syncOnce(identity: Identity, baseUrl: string): Promise<SyncOutcome> {
  if (!navigator.onLine) {
    return { ok: false, pushed: 0, pulled: 0, seq: 0, message: 'Offline. The mirror will catch up later.' }
  }

  const state = await getSyncState()
  const linked = state.accountLinked ?? false
  let since = state.lastServerSeq
  let stateSince = state.lastStateSeq ?? 0
  let pushed = 0
  let pulled = 0

  // The budget is spent per HTTP request, not per sync run, since a single
  // run can span many rounds. Carried over in Dexie so a reload mid-day does
  // not reset a client that is somehow burning through it.
  const todayKey = toDayKey(Date.now())
  let requestsUsed = state.requestsDayKey === todayKey ? state.requestsToday : 0

  /** Every return path persists the budget alongside whatever else changed. */
  const persist = (patch: Partial<Omit<SyncState, 'id' | 'requestsToday' | 'requestsDayKey'>>) =>
    saveSyncState({ ...patch, requestsToday: requestsUsed, requestsDayKey: todayKey })

  try {
    if (!state.logResent) {
      await enqueueWholeLog()
      await saveSyncState({ logResent: true })
    }

    const batches = chunk(await collectPendingRows(linked), MAX_ROWS_PER_REQUEST)
    for (const batch of batches.length > 0 ? batches : [[]]) {
      const sent = new Map(batch.map((row) => [row.entryId, row.json]))
      let rounds = 0
      let hasMore = true

      while (hasMore && rounds < MAX_ROUNDS_PER_RUN) {
        if (requestsUsed >= DAILY_REQUEST_CAP) {
          await persist({ lastError: 'Daily sync request budget reached.' })
          return {
            ok: false,
            pushed,
            pulled,
            seq: since,
            message: 'Daily sync request budget reached. Sync will resume tomorrow.',
          }
        }

        // The batch's rows go on the first round only; the rest of its rounds
        // only drain the server's backlog, so nothing is posted twice.
        const wire = toWire(rounds === 0 ? batch : [])
        rounds += 1
        const result = await exchange(identity, baseUrl, {
          since,
          changes: wire.changes,
          ...(linked ? { state: { since: stateSince, rows: wire.state } } : {}),
        })
        // Counted win or lose: a 401 or a 500 still spent one of the Worker's
        // 100,000 daily requests.
        requestsUsed += 1

        if (!result.ok) {
          await persist({ lastError: result.lastError })
          return { ok: false, pushed, pulled, seq: since, message: result.message }
        }

        const { data } = result
        const applied = await applyRemoteRows(data.rows)
        pulled += applied.sessions + applied.sets + applied.bodyMetrics
        since = Math.max(since, data.seq)
        hasMore = data.hasMore

        if (data.state) {
          pulled += await applyRemoteState(data.state.rows as RemoteStateRow[], sent)
          stateSince = Math.max(stateSince, data.state.seq)
          hasMore ||= data.state.hasMore
        }

        // Only clear the outbox once the server has taken the rows, and only
        // once per batch: `pushed` counts what this device actually handed
        // over, not the server's per-round echo of it.
        if (rounds === 1 && batch.length > 0) {
          await clearOutboxEntries(batch)
          pushed += batch.length
        }
      }
    }

    await persist({
      lastServerSeq: since,
      lastStateSeq: stateSince,
      lastSyncedAt: Date.now(),
      hunterId: identity.hunterId,
      lastError: null,
    })

    return { ok: true, pushed, pulled, seq: since }
  } catch {
    // Never log the error object: a failed request can carry the body.
    await persist({ lastError: 'Could not reach the mirror.' })
    return { ok: false, pushed, pulled, seq: since, message: 'Could not reach the mirror.' }
  }
}

export interface DownloadedAccount {
  log: SyncResponse['rows']
  state: RemoteStateRow[]
  lastServerSeq: number
  lastStateSeq: number
}

/**
 * Downloads everything the mirror holds for a hunter, without touching this
 * device. The caller stores it in one go, so a dropped connection half-way
 * through costs a retry and nothing else.
 */
export async function downloadAccount(
  identity: Identity,
  baseUrl = '',
): Promise<{ ok: true; account: DownloadedAccount } | { ok: false; message: string }> {
  const account: DownloadedAccount = {
    log: { sessions: [], sets: [], bodyMetrics: [] },
    state: [],
    lastServerSeq: 0,
    lastStateSeq: 0,
  }
  const empty = toWire([])
  try {
    for (let hasMore = true; hasMore; ) {
      const result = await exchange(identity, baseUrl, {
        since: account.lastServerSeq,
        changes: empty.changes,
        state: { since: account.lastStateSeq, rows: [] },
      })
      if (!result.ok) return { ok: false, message: result.message }
      const { data } = result
      account.log.sessions.push(...data.rows.sessions)
      account.log.sets.push(...data.rows.sets)
      account.log.bodyMetrics.push(...data.rows.bodyMetrics)
      account.state.push(...((data.state?.rows ?? []) as RemoteStateRow[]))
      hasMore =
        (data.hasMore && data.seq > account.lastServerSeq) ||
        (data.state !== undefined && data.state.hasMore && data.state.seq > account.lastStateSeq)
      account.lastServerSeq = data.seq
      account.lastStateSeq = data.state?.seq ?? 0
    }
    return { ok: true, account }
  } catch {
    return { ok: false, message: 'Could not reach the server. Check your connection and try again.' }
  }
}

/** Deletes the mirror's copy. The device keeps its own log either way. */
export async function forgetMirror(identity: Identity, baseUrl = ''): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/api/forget-me`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${identity.licenseKey}` },
    })
    if (response.ok) await saveSyncState({ lastServerSeq: 0, lastStateSeq: 0, lastSyncedAt: null, lastError: null, accountLinked: false })
    return response.ok
  } catch {
    return false
  }
}

/** The VAPID public key, fetched rather than bundled so it can be rotated. */
export async function fetchPushKey(identity: Identity, baseUrl = ''): Promise<string | null> {
  try {
    const response = await fetch(`${baseUrl}/api/push/key`, {
      headers: { Authorization: `Bearer ${identity.licenseKey}` },
    })
    if (!response.ok) return null
    const body = (await response.json()) as { publicKey?: string }
    return body.publicKey ?? null
  } catch {
    return null
  }
}

export async function registerPushSubscription(
  identity: Identity,
  subscription: PushSubscription,
  baseUrl = '',
): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/api/push/subscribe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${identity.licenseKey}`,
      },
      body: JSON.stringify({ subscription: subscription.toJSON() }),
    })
    return response.ok
  } catch {
    return false
  }
}

export async function removePushSubscription(
  identity: Identity,
  endpoint: string,
  baseUrl = '',
): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/api/push/unsubscribe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${identity.licenseKey}`,
      },
      body: JSON.stringify({ endpoint }),
    })
    return response.ok
  } catch {
    return false
  }
}
