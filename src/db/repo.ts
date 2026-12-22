/**
 * The repository. The only module besides `db.ts` that knows IndexedDB exists.
 *
 * Every write goes to the device first and returns immediately. Sync happens
 * later and its failure is never an error the hunter sees, so nothing here
 * awaits a network response and nothing here can block logging a set.
 *
 * Log rows are append-only: `addSet` and `startSession` insert, and a
 * correction is a new row carrying `supersedes` rather than an edit.
 */
import * as z from 'zod'
import type { Table } from 'dexie'
import {
  ACCOUNT_TABLES,
  AllocationSchema,
  DeclaredAbsenceSchema,
  FORCE_VERSION,
  ProgressSchema,
  db,
  type AccountTable,
  type Allocation,
  type DeclaredAbsence,
  type OutboxEntry,
  type Progress,
  type SyncState,
} from './db'
import { LEGACY_SEED_ROUTINES_CST, SEED_EXERCISES, SEED_ROUTINES, SEED_ROUTINES_BODYWEIGHT } from './seed'
import { createIdentity, identityFromSecret, type Identity } from '../sync/identity'
import {
  BodyMetricSchema,
  ExerciseSchema,
  ProfileSchema,
  QuestLogSchema,
  RoutineSchema,
  SessionLogSchema,
  SetLogSchema,
  SettingsSchema,
  ShadowSchema,
  TitleSchema,
  type BodyMetric,
  type Equipment,
  type Exercise,
  type PersonalRecord,
  type Profile,
  type QuestLog,
  type Routine,
  type SessionLog,
  type SetLog,
  type Settings,
  type Shadow,
  type StatBlock,
  type SubstitutionReason,
  type Title,
} from '../domain/types'
import { isBodyweightProgramme } from '../domain/equipment'
import { toDayKey } from '../domain/time'
import { ZERO_STATS } from '../domain/stats'

function newId(): string {
  return crypto.randomUUID()
}

/**
 * Rows read back out of IndexedDB are validated, because they may have been
 * written by an older version of the app. A row that no longer parses is
 * dropped from the result rather than crashing the screen that asked for it.
 */
function parseAll<T>(schema: z.ZodType<T>, rows: unknown[], label: string): T[] {
  const out: T[] = []
  for (const row of rows) {
    const result = schema.safeParse(row)
    if (result.success) out.push(result.data)
    else if (import.meta.env.DEV) {
      // Never log the row itself. It carries health data.
      console.warn(`Dropped an unreadable ${label} row from IndexedDB.`)
    }
  }
  return out
}

/* ------------------------------------------------------------------ */
/* Seeding                                                             */
/* ------------------------------------------------------------------ */

const DEFAULT_SETTINGS: Settings = {
  id: 'settings',
  updatedAt: 0,
  soundEnabled: true,
  hapticsEnabled: true,
  keepScreenAwake: true,
  pushEnabled: false,
  syncEnabled: false,
  dismissedAdvisories: [],
  systemIntroSeen: false,
  installPromptDismissedAt: null,
  installNudgeSeen: false,
}

const DEFAULT_PROGRESS: Progress = {
  id: 'state',
  towerFloorCleared: 0,
  gatesCleared: 0,
  redGatesCleared: 0,
  dailyQuestsCompleted: 0,
  gold: 0,
  restTokens: 2,
  restTokensMonth: '',
  lastDeloadDayKey: null,
  trainingStartDayKey: null,
  doubleDungeonSeenAt: null,
  bodyweightFactorAnnouncedAt: null,
  updatedAt: 0,
}

/**
 * Puts the exercise library in place. Safe to call on every start, including
 * the very first, when no profile exists yet and equipment access is
 * therefore unknowable.
 *
 * Exercises are seed data the hunter never edits, so they are upserted
 * unconditionally (`bulkPut`) — otherwise a shipped correction to the
 * library (a fixed `bodyweightFactor`, a new fallback) never reaches a
 * device that was already seeded before it existed; it just keeps reading
 * the old row back through Zod's default forever (F1).
 *
 * Routines used to seed here too, unconditionally and add-only. That is
 * exactly what put the barbell six on a bodyweight hunter's phone before a
 * profile — and therefore equipment access — existed to pick the right set:
 * see docs/bodyweight-gates-plan.md §1. Routine seeding now happens only in
 * `reconcileRoutines`, which needs a profile to call it with.
 */
export async function ensureSeeded(): Promise<void> {
  await db.transaction('rw', db.exercises, db.settings, db.progress, async () => {
    await db.exercises.bulkPut(SEED_EXERCISES as Exercise[])

    if (!(await db.settings.get('settings'))) {
      await db.settings.put({ ...DEFAULT_SETTINGS, updatedAt: Date.now() })
    }
    if (!(await db.progress.get('state'))) {
      await db.progress.put({ ...DEFAULT_PROGRESS, updatedAt: Date.now() })
    }
  })
}

// Includes LEGACY_SEED_ROUTINES_CST alongside the two live sets: a hunter
// still seeded with the old CST split has rows whose id no longer appears in
// SEED_ROUTINES at all now that it holds the Push/Pull/Legs content, and
// `reconcileRoutines` below needs every id we have ever shipped under, not
// just the current ones, to recognize their rows as seed-derived.
const ALL_SEED_ROUTINES_BY_ID: ReadonlyMap<string, Routine> = new Map(
  [...SEED_ROUTINES, ...SEED_ROUTINES_BODYWEIGHT, ...LEGACY_SEED_ROUTINES_CST].map((r) => [r.id, r]),
)

// Positional arrays rather than the row itself, so key order in a stored row
// can never read as a difference and rewrite the table on every load.
function routineContentKey(r: Routine): string {
  return JSON.stringify([
    r.dayOfWeek,
    r.name,
    r.gateRank,
    r.blocks.map((b) => [
      b.type,
      b.items.map((i) => [i.exerciseId, i.sets, i.repRange[0], i.repRange[1], i.restSec]),
    ]),
  ])
}

/**
 * Brings the seeded routine set in line with what `equipmentAccess` implies
 * — bodyweight or barbell — replacing it wholesale, but only when doing so
 * is provably safe. See docs/bodyweight-gates-plan.md §5b.
 *
 * "Safe" is checked by id, not content. There is no routine-edit path in the
 * app yet (confirmed structurally: `db.routines` is written only here and by
 * `wipeEverything`), so every row on every device was necessarily put there
 * by a past run of this function — its content may have drifted from
 * whatever `ALL_SEED_ROUTINES_BY_ID` captures today if a correction shipped
 * after that device was seeded (exactly what stranded hunters on the old CST
 * week after Cable External Rotation was added to it), but its id proves its
 * origin regardless. Matching on content as a safety proof was tried and
 * reverted: it can only make this check fail *more* often on rows nothing has
 * touched, never catch a real edit, since nothing yet can produce one.
 *
 * The same argument is why a matching id set is not "already current": a row
 * with a live id but stale content is refreshed, exactly as `ensureSeeded`
 * upserts exercises. Without that, a correction that keeps its id (a swapped
 * exercise, a set count) never reaches a device that was seeded before it.
 * The day routine editing ships, an edited row still carries a seed id, so
 * both halves of this stop holding and this function has to change with it,
 * not just its assumption.
 *
 * Deferred entirely while a session is open: `gate.tsx` and `state.ts` both
 * resolve a session's own routine by id, and deleting it out from under an
 * in-progress session would break that resolution mid-workout.
 */
export async function reconcileRoutines(equipmentAccess: readonly Equipment[]): Promise<void> {
  const wanted = isBodyweightProgramme(equipmentAccess) ? SEED_ROUTINES_BODYWEIGHT : SEED_ROUTINES

  await db.transaction('rw', db.sessions, db.routines, async () => {
    const openSession = await db.sessions.filter((s) => s.endedAt === null).first()
    if (openSession) return

    const existing = await parseAll(RoutineSchema, await db.routines.toArray(), 'routine')
    const wantedById = new Map(wanted.map((r) => [r.id, r]))
    const alreadyCurrent =
      existing.length === wantedById.size &&
      existing.every((r) => {
        const seedRow = wantedById.get(r.id)
        return seedRow !== undefined && routineContentKey(r) === routineContentKey(seedRow)
      })
    if (alreadyCurrent) return

    const isUntouched = existing.every((row) => ALL_SEED_ROUTINES_BY_ID.has(row.id))
    if (!isUntouched) return // an id we never shipped — once routines are editable, never discard a real edit silently

    // Gate history is derived from each ended session's own routineId
    // (state.ts's clearedGates), not a separate table, so the remap is a
    // direct rewrite of that field: same dayOfWeek, the new set's id for it.
    // Without this, every gate cleared in the last 14 days stops matching
    // and, past 7, breaks — charging BACKLOG_SURCHARGE for switching
    // equipment.
    const sessions = await db.sessions.toArray()
    for (const routine of existing) {
      const replacement = wanted.find((r) => r.dayOfWeek === routine.dayOfWeek)
      if (!replacement || replacement.id === routine.id) continue
      for (const session of sessions) {
        if (session.routineId === routine.id) {
          await db.sessions.update(session.id, { routineId: replacement.id })
        }
      }
    }

    await db.routines.clear()
    await db.routines.bulkAdd(wanted as Routine[])
  })
}

/* ------------------------------------------------------------------ */
/* Identity                                                            */
/* ------------------------------------------------------------------ */

export async function getStoredIdentity(): Promise<Identity | null> {
  const row = await db.identity.get('self')
  if (!row) return null
  return identityFromSecret(row.secret)
}

/**
 * Mints the Hunter Secret on first call and returns the same identity on
 * every call after. Has no network consequence — `syncEnabled` defaults to
 * false, so this contacts nothing.
 */
export async function ensureIdentity(): Promise<Identity> {
  const existing = await db.identity.get('self')
  if (existing) return identityFromSecret(existing.secret)

  const identity = await createIdentity()
  await db.identity.put({ id: 'self', secret: identity.secret, createdAt: Date.now() })
  return identity
}

/** Abandons the mirror identity. Distinct from `wipeEverything`, on purpose. */
export async function forgetIdentity(): Promise<void> {
  await db.identity.delete('self')
}

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

export async function getExercises(): Promise<Exercise[]> {
  return parseAll(ExerciseSchema, await db.exercises.toArray(), 'exercise')
}

export async function getRoutines(): Promise<Routine[]> {
  return parseAll(RoutineSchema, await db.routines.toArray(), 'routine')
}

export async function getSessions(): Promise<SessionLog[]> {
  return parseAll(SessionLogSchema, await db.sessions.toArray(), 'session')
}

export async function getSets(): Promise<SetLog[]> {
  return parseAll(SetLogSchema, await db.sets.toArray(), 'set')
}

export async function getSetsForSession(sessionId: string): Promise<SetLog[]> {
  return parseAll(
    SetLogSchema,
    await db.sets.where('sessionId').equals(sessionId).toArray(),
    'set',
  )
}

export async function getBodyMetrics(): Promise<BodyMetric[]> {
  return parseAll(BodyMetricSchema, await db.bodyMetrics.orderBy('recordedAt').toArray(), 'body metric')
}

export async function getQuests(): Promise<QuestLog[]> {
  return parseAll(QuestLogSchema, await db.quests.toArray(), 'quest')
}

export async function getQuestsForDay(dayKey: string): Promise<QuestLog[]> {
  return parseAll(QuestLogSchema, await db.quests.where('dayKey').equals(dayKey).toArray(), 'quest')
}

export async function getShadows(): Promise<Shadow[]> {
  return parseAll(ShadowSchema, await db.shadows.toArray(), 'shadow')
}

export async function getTitles(): Promise<Title[]> {
  return db.titles.toArray()
}

export async function getPersonalRecords(): Promise<PersonalRecord[]> {
  return db.personalRecords.toArray()
}

export async function getProfile(): Promise<Profile | null> {
  const row = await db.profile.get('profile')
  if (!row) return null
  const parsed = ProfileSchema.safeParse(row)
  return parsed.success ? parsed.data : null
}

export async function getSettings(): Promise<Settings> {
  const row = await db.settings.get('settings')
  const parsed = SettingsSchema.safeParse(row)
  return parsed.success ? parsed.data : { ...DEFAULT_SETTINGS, updatedAt: Date.now() }
}

export async function getAllocation(): Promise<StatBlock> {
  const row = await db.allocation.get('state')
  return row?.allocated ?? ZERO_STATS
}

export async function getProgress(): Promise<Progress> {
  return (await db.progress.get('state')) ?? { ...DEFAULT_PROGRESS, updatedAt: Date.now() }
}

export async function getAbsences(): Promise<DeclaredAbsence[]> {
  return db.absences.toArray()
}

export async function getSyncState(): Promise<SyncState> {
  return (
    (await db.syncState.get('state')) ?? {
      id: 'state',
      lastServerSeq: 0,
      lastSyncedAt: null,
      hunterId: null,
      lastError: null,
      requestsToday: 0,
      requestsDayKey: '',
    }
  )
}

/* ------------------------------------------------------------------ */
/* Writes                                                             */
/* ------------------------------------------------------------------ */

/** Queues a row for the mirror. Never blocks the write that produced it. */
async function enqueue(table: OutboxEntry['table'], rowId: string): Promise<void> {
  await db.outbox.put({ id: `${table}:${rowId}`, table, rowId, createdAt: Date.now() })
}

export async function saveProfile(profile: Profile): Promise<void> {
  await db.profile.put(ProfileSchema.parse(profile))
  await enqueue('profile', profile.id)
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const current = await getSettings()
  const next = SettingsSchema.parse({ ...current, ...patch, id: 'settings', updatedAt: Date.now() })
  await db.settings.put(next)
  await enqueue('settings', next.id)
  return next
}

export async function saveAllocation(allocated: StatBlock): Promise<void> {
  const row: Allocation = { id: 'state', allocated, updatedAt: Date.now() }
  await db.allocation.put(row)
  await enqueue('allocation', row.id)
}

export async function updateProgress(patch: Partial<Omit<Progress, 'id'>>): Promise<Progress> {
  const current = await getProgress()
  const next: Progress = { ...current, ...patch, id: 'state', updatedAt: Date.now() }
  await db.progress.put(next)
  await enqueue('progress', next.id)
  return next
}

export async function startSession(input: {
  routineId: string | null
  questId?: string
  bodyweightKg?: number
  at?: number
}): Promise<SessionLog> {
  const startedAt = input.at ?? Date.now()
  const session: SessionLog = SessionLogSchema.parse({
    id: newId(),
    routineId: input.routineId,
    questId: input.questId,
    startedAt,
    endedAt: null,
    dayKey: toDayKey(startedAt),
    bodyweightKg: input.bodyweightKg,
  })
  await db.sessions.add(session)
  await enqueue('sessions', session.id)

  // The first session ever is what the deload calendar counts from.
  const progress = await getProgress()
  if (!progress.trainingStartDayKey) {
    await updateProgress({ trainingStartDayKey: session.dayKey })
  }

  return session
}

export async function endSession(sessionId: string, at?: number): Promise<void> {
  const endedAt = at ?? Date.now()
  await db.sessions.update(sessionId, { endedAt })
  await enqueue('sessions', sessionId)
}

/**
 * Discards an open session outright: deletes the session row, every set
 * logged against it, and any outbox entries pointing at either, so nothing
 * tries to sync a session that was abandoned rather than finished. Unlike
 * `endSession`, this is not "finish with whatever was done" — it is "this
 * session never happened", for a hunter who opened a gate by mistake or is
 * clearing a stuck row left behind by an earlier crash.
 */
export async function abandonSession(sessionId: string): Promise<void> {
  const setIds = await db.sets.where('sessionId').equals(sessionId).primaryKeys()
  await db.transaction('rw', db.sessions, db.sets, db.outbox, async () => {
    await db.sessions.delete(sessionId)
    await db.sets.bulkDelete(setIds)
    await db.outbox.bulkDelete([
      `sessions:${sessionId}`,
      ...setIds.map((id) => `sets:${id}`),
    ])
  })
}

/** Appends one set. The row is never updated after this. */
export async function addSet(input: {
  sessionId: string
  exerciseId: string
  order: number
  weight: number
  reps: number
  seconds?: number
  metres?: number
  rpe?: number
  isWarmup?: boolean
  at?: number
  substitutedFor?: string
  substitutionReason?: SubstitutionReason
}): Promise<SetLog> {
  const set: SetLog = SetLogSchema.parse({
    id: newId(),
    sessionId: input.sessionId,
    exerciseId: input.exerciseId,
    order: input.order,
    weight: input.weight,
    reps: input.reps,
    seconds: input.seconds,
    metres: input.metres,
    rpe: input.rpe,
    isWarmup: input.isWarmup ?? false,
    completedAt: input.at ?? Date.now(),
    substitutedFor: input.substitutedFor,
    substitutionReason: input.substitutionReason,
  })
  await db.sets.add(set)
  await enqueue('sets', set.id)
  return set
}

/**
 * Corrects an earlier set by appending a replacement that supersedes it. The
 * original row stays exactly where it is, which is what makes the log
 * re-gradeable.
 */
export async function correctSet(
  originalId: string,
  patch: { weight?: number; reps?: number; rpe?: number; isWarmup?: boolean },
): Promise<SetLog | null> {
  const original = await db.sets.get(originalId)
  if (!original) return null

  const replacement: SetLog = SetLogSchema.parse({
    ...original,
    ...patch,
    id: newId(),
    supersedes: originalId,
    completedAt: original.completedAt,
  })
  await db.sets.add(replacement)
  await enqueue('sets', replacement.id)
  return replacement
}

export async function addBodyMetric(input: {
  weightKg: number
  waistCm?: number
  neckCm?: number
  hipCm?: number
  bodyFatPct?: number
  bodyFatSource?: BodyMetric['bodyFatSource']
  at?: number
}): Promise<BodyMetric> {
  const recordedAt = input.at ?? Date.now()
  const metric: BodyMetric = BodyMetricSchema.parse({
    id: newId(),
    dayKey: toDayKey(recordedAt),
    recordedAt,
    weightKg: input.weightKg,
    waistCm: input.waistCm,
    neckCm: input.neckCm,
    hipCm: input.hipCm,
    bodyFatPct: input.bodyFatPct,
    bodyFatSource: input.bodyFatSource,
  })
  await db.bodyMetrics.add(metric)
  await enqueue('bodyMetrics', metric.id)
  return metric
}

export async function putQuest(quest: QuestLog): Promise<void> {
  await db.quests.put(QuestLogSchema.parse(quest))
  await enqueue('quests', quest.id)
}

export async function setQuestStatus(id: string, status: QuestLog['status']): Promise<void> {
  await db.quests.update(id, { status })
  await enqueue('quests', id)
}

export async function addShadow(shadow: Shadow): Promise<void> {
  await db.shadows.put(ShadowSchema.parse(shadow))
  await enqueue('shadows', shadow.id)
}

export async function setShadowActive(id: string, active: boolean): Promise<void> {
  await db.shadows.update(id, { active })
  await enqueue('shadows', id)
}

export async function addTitle(title: Title): Promise<void> {
  await db.titles.put(title)
  await enqueue('titles', title.id)
}

export async function putPersonalRecord(record: PersonalRecord): Promise<void> {
  await db.personalRecords.put(record)
}

export async function declareAbsence(
  dayKey: string,
  reason: 'illness' | 'travel',
): Promise<void> {
  await db.absences.put({ dayKey, reason, declaredAt: Date.now() })
  await enqueue('absences', dayKey)
}

export async function undeclareAbsence(dayKey: string): Promise<void> {
  await db.absences.delete(dayKey)
}

/* ------------------------------------------------------------------ */
/* Sync plumbing                                                      */
/* ------------------------------------------------------------------ */

/**
 * Clears entries the server has acknowledged. One re-queued since it was read
 * describes a newer version of the row, so it stays.
 */
export async function clearOutboxEntries(sent: readonly { entryId: string; createdAt: number }[]): Promise<void> {
  await db.transaction('rw', db.outbox, async () => {
    const current = await db.outbox.bulkGet(sent.map((row) => row.entryId))
    const done = sent.filter((row, i) => current[i]?.createdAt === row.createdAt)
    await db.outbox.bulkDelete(done.map((row) => row.entryId))
  })
}

export async function saveSyncState(patch: Partial<Omit<SyncState, 'id'>>): Promise<SyncState> {
  const current = await getSyncState()
  const next: SyncState = { ...current, ...patch, id: 'state' }
  await db.syncState.put(next)
  return next
}

interface LogRows {
  sessions: unknown[]
  sets: unknown[]
  bodyMetrics: unknown[]
}

/** An account row as the server sends it: the payload plus the version it is now at. */
export interface RemoteStateRow {
  seq: number
  kind: AccountTable
  id: string
  row: unknown
}

/**
 * Applies log rows pulled from the mirror. Uses `put` rather than `add` so a
 * row this device already has is simply overwritten with an identical copy,
 * which makes the pull idempotent.
 *
 * An open session is dropped: it is either in progress on another device or a
 * copy an older version mirrored before the gate ended, and storing it here
 * would leave this device with a gate nobody can finish.
 */
export async function applyRemoteRows(
  rows: Partial<LogRows>,
): Promise<{ sessions: number; sets: number; bodyMetrics: number }> {
  const sessions = parseAll(SessionLogSchema, rows.sessions ?? [], 'remote session').filter((s) => s.endedAt !== null)
  const sets = parseAll(SetLogSchema, rows.sets ?? [], 'remote set')
  const bodyMetrics = parseAll(BodyMetricSchema, rows.bodyMetrics ?? [], 'remote body metric')

  await db.transaction('rw', db.sessions, db.sets, db.bodyMetrics, async () => {
    if (sessions.length > 0) await db.sessions.bulkPut(sessions)
    if (sets.length > 0) await db.sets.bulkPut(sets)
    if (bodyMetrics.length > 0) await db.bodyMetrics.bulkPut(bodyMetrics)
  })

  return { sessions: sessions.length, sets: sets.length, bodyMetrics: bodyMetrics.length }
}

const ACCOUNT_SCHEMAS: Record<AccountTable, z.ZodType> = {
  profile: ProfileSchema,
  settings: SettingsSchema,
  progress: ProgressSchema,
  allocation: AllocationSchema,
  quests: QuestLogSchema,
  shadows: ShadowSchema,
  titles: TitleSchema,
  absences: DeclaredAbsenceSchema,
}

/** Their row types differ, and every use here is by primary key. */
const accountTable = (name: AccountTable): Table<any, string> => db[name] as unknown as Table<any, string>

/** Writes one account row, keeping the settings that describe this device rather than the hunter. */
async function putAccountRow(kind: AccountTable, row: unknown): Promise<boolean> {
  const parsed = ACCOUNT_SCHEMAS[kind].safeParse(row)
  if (!parsed.success) return false
  if (kind !== 'settings') {
    await accountTable(kind).put(parsed.data)
    return true
  }
  const here = await getSettings()
  await db.settings.put({
    ...(parsed.data as Settings),
    syncEnabled: here.syncEnabled,
    pushEnabled: here.pushEnabled,
    installPromptDismissedAt: here.installPromptDismissedAt,
    installNudgeSeen: here.installNudgeSeen,
  })
  return true
}

/**
 * Applies account rows pulled from the mirror. The server only sends a row
 * newer than this device's cursor, so it wins over a local change that has not
 * been accepted: that change was made to a version that no longer exists.
 *
 * `sent` is what this run just pushed. A row coming back unchanged is the
 * acknowledgement of our own write, so only its version is recorded and any
 * change made while the request was in flight is left queued.
 */
export async function applyRemoteState(
  rows: readonly RemoteStateRow[],
  sent: ReadonlyMap<string, string>,
): Promise<number> {
  let applied = 0
  await db.transaction('rw', [...ACCOUNT_TABLES.map(accountTable), db.outbox, db.stateVersions], async () => {
    for (const { seq, kind, id, row } of rows) {
      const key = `${kind}:${id}`
      const known = (await db.stateVersions.get(key))?.seq ?? 0
      if (seq <= known) continue
      if (sent.get(key) === JSON.stringify(row)) {
        await db.stateVersions.put({ id: key, seq })
        continue
      }
      // Marked to replace the server's copy, in a batch still to be sent.
      if (known === FORCE_VERSION && !sent.has(key)) continue
      if (!(await putAccountRow(kind, row))) continue
      await db.stateVersions.put({ id: key, seq })
      await db.outbox.delete(key)
      applied += 1
    }
  })
  return applied
}

/** One row waiting to go up, serialised once so what was sent can be recognised when it returns. */
export interface PendingRow {
  entryId: string
  createdAt: number
  table: OutboxEntry['table']
  id: string
  json: string
  /** The version being replaced. Only meaningful for account rows. */
  base: number
}

/**
 * Everything the mirror has not seen. An open session waits, with its sets,
 * until the gate ends: a row is not a result until it is complete (rule 15),
 * and an abandoned gate then never reaches the mirror at all.
 */
export async function collectPendingRows(includeAccount: boolean): Promise<PendingRow[]> {
  const entries = await db.outbox.orderBy('createdAt').toArray()
  const openIds = new Set((await db.sessions.filter((s) => s.endedAt === null).toArray()).map((s) => s.id))
  const versions = new Map((await db.stateVersions.toArray()).map((v) => [v.id, v.seq]))

  const pending: PendingRow[] = []
  for (const table of ['sessions', 'sets', 'bodyMetrics', ...(includeAccount ? ACCOUNT_TABLES : [])] as const) {
    const mine = entries.filter((entry) => entry.table === table)
    const rows = await (db[table] as unknown as Table<any, string>).bulkGet(mine.map((entry) => entry.rowId))
    rows.forEach((row, i) => {
      const entry = mine[i]!
      if (!row || openIds.has(table === 'sessions' ? row.id : row.sessionId)) return
      pending.push({
        entryId: entry.id,
        createdAt: entry.createdAt,
        table,
        id: entry.rowId,
        json: JSON.stringify(row),
        base: versions.get(entry.id) ?? 0,
      })
    })
  }
  return pending
}

async function enqueueAll(table: OutboxEntry['table'], ids: readonly string[]): Promise<void> {
  const createdAt = Date.now()
  await db.outbox.bulkPut(ids.map((rowId) => ({ id: `${table}:${rowId}`, table, rowId, createdAt })))
}

/** Queues the whole log again. The mirror ignores what it already holds correctly. */
export async function enqueueWholeLog(): Promise<void> {
  for (const table of ['sessions', 'sets', 'bodyMetrics'] as const) {
    await enqueueAll(table, (await db[table].toCollection().primaryKeys()) as string[])
  }
}

/**
 * Makes this device the source of the account: everything on it is queued, and
 * its account rows replace whatever the mirror holds. Only for a device that is
 * not already sharing its account, which is what stops a stale one doing it.
 */
export async function shareWholeAccount(): Promise<void> {
  await enqueueWholeLog()
  for (const table of ACCOUNT_TABLES) {
    const ids = await accountTable(table).toCollection().primaryKeys()
    await enqueueAll(table, ids)
    await db.stateVersions.bulkPut(ids.map((id) => ({ id: `${table}:${id}`, seq: FORCE_VERSION })))
  }
  await saveSyncState({ accountLinked: true, logResent: true })
}

/**
 * Turns this device into the downloaded account, in one transaction so a
 * failure part-way leaves it exactly as it was. Workouts already logged here
 * are kept and queued to join the account. Everything else is replaced.
 */
export async function adoptAccount(account: {
  identity: Identity
  log: LogRows
  state: readonly RemoteStateRow[]
  lastServerSeq: number
  lastStateSeq: number
}): Promise<void> {
  const hasState = account.state.length > 0
  await db.transaction('rw', db.tables, async () => {
    await enqueueWholeLog()
    await applyRemoteRows(account.log)
    await db.outbox.where('id').anyOf(logEntryIds(account.log)).delete()

    await db.stateVersions.clear()
    if (hasState) {
      await db.outbox.filter((entry) => (ACCOUNT_TABLES as readonly string[]).includes(entry.table)).delete()
      for (const table of ACCOUNT_TABLES) if (table !== 'settings') await accountTable(table).clear()
      await applyRemoteState(account.state, new Map())
    }

    await db.settings.put({ ...(await getSettings()), syncEnabled: true, updatedAt: Date.now() })
    await db.identity.put({ id: 'self', secret: account.identity.secret, createdAt: Date.now() })
    await saveSyncState({
      hunterId: account.identity.hunterId,
      lastServerSeq: account.lastServerSeq,
      lastStateSeq: account.lastStateSeq,
      lastSyncedAt: Date.now(),
      lastError: null,
      accountLinked: hasState,
      logResent: true,
    })
  })
}

function logEntryIds(log: LogRows): string[] {
  // An open copy is not what the account should keep, so a finished one here still goes up.
  return (['sessions', 'sets', 'bodyMetrics'] as const).flatMap((table) =>
    (log[table] as { id?: string; endedAt?: number | null }[])
      .filter((row) => row.endedAt !== null)
      .map((row) => `${table}:${row.id}`),
  )
}

/**
 * Wipes every table. Used by the "start over" control in settings, and
 * deliberately explicit about what it destroys rather than being reachable by
 * accident.
 *
 * Keeps the Hunter Secret by default: resetting training history should not
 * silently abandon the mirror. Pass `forgetIdentity: true` for the separate,
 * explicitly named path that does both.
 */
export async function wipeEverything(options?: { forgetIdentity?: boolean }): Promise<void> {
  // Explicitly `any`: the tables being cleared have no field in common, and
  // Dexie's own `transaction` signature only wants them as a scope list.
  const tables: Table<any, any, any>[] = [
    db.exercises,
    db.routines,
    db.sessions,
    db.sets,
    db.bodyMetrics,
    db.quests,
    db.shadows,
    db.titles,
    db.personalRecords,
    db.profile,
    db.settings,
    db.allocation,
    db.progress,
    db.absences,
    db.outbox,
    db.syncState,
    db.stateVersions,
  ]
  if (options?.forgetIdentity) tables.push(db.identity)

  await db.transaction('rw', tables, async () => {
    await Promise.all([
      db.exercises.clear(),
      db.routines.clear(),
      db.sessions.clear(),
      db.sets.clear(),
      db.bodyMetrics.clear(),
      db.quests.clear(),
      db.shadows.clear(),
      db.titles.clear(),
      db.personalRecords.clear(),
      db.profile.clear(),
      db.settings.clear(),
      db.allocation.clear(),
      db.progress.clear(),
      db.absences.clear(),
      db.outbox.clear(),
      db.syncState.clear(),
      db.stateVersions.clear(),
      ...(options?.forgetIdentity ? [db.identity.clear()] : []),
    ])
  })
}
