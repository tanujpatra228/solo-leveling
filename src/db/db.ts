/**
 * The IndexedDB schema. This is the source of truth for the whole app — the
 * server is a mirror and never a dependency.
 *
 * This module and `repo.ts` are the only places that know Dexie exists.
 * Components call the repository.
 */
import Dexie, { type EntityTable } from 'dexie'
import * as z from 'zod'
import { DayKeySchema, StatBlockSchema } from '../domain/types'
import type {
  BodyMetric,
  Exercise,
  PersonalRecord,
  Profile,
  QuestLog,
  Routine,
  SessionLog,
  SetLog,
  Settings,
  Shadow,
  Title,
} from '../domain/types'

/**
 * The tables that make up an account besides the append-only log. Their rows
 * change in place, so they travel with a version rather than as log entries.
 * Routines are absent: every device derives them from the profile's equipment.
 */
export const ACCOUNT_TABLES = [
  'profile',
  'settings',
  'progress',
  'allocation',
  'quests',
  'shadows',
  'titles',
  'absences',
] as const
export type AccountTable = (typeof ACCOUNT_TABLES)[number]

/** The version of an account row this device last saw. `FORCE_VERSION` means replace whatever is there. */
export interface StateVersion {
  /** `table:rowId`, the same id the outbox uses. */
  id: string
  seq: number
}
export const FORCE_VERSION = -1

/**
 * Rows waiting to be pushed to the mirror. Kept as a separate table rather than
 * a flag on the log rows themselves, so that `SessionLog` and `SetLog` stay
 * genuinely immutable once written.
 */
export interface OutboxEntry {
  id: string
  table: 'sessions' | 'sets' | 'bodyMetrics' | AccountTable
  rowId: string
  createdAt: number
}

/**
 * The Hunter Secret, persisted. Its own store rather than folded into
 * `SyncState`, so "wipe my training history, keep my key" is expressible:
 * `wipeEverything` excludes this table unless explicitly told otherwise.
 */
export interface StoredIdentity {
  id: 'self'
  /** 15 random bytes. The credential. Never logged, never rendered. */
  secret: Uint8Array
  createdAt: number
}

/** Everything about talking to the mirror. One row, id `state`. */
export interface SyncState {
  id: 'state'
  /** The highest sequence number received from the server. */
  lastServerSeq: number
  lastSyncedAt: number | null
  /** SHA-256 of the Hunter Secret, which is the account identifier. */
  hunterId: string | null
  lastError: string | null
  /** Requests spent against today's client-side budget (F5). Resets when
   *  `requestsDayKey` no longer matches today. */
  requestsToday: number
  requestsDayKey: string
  /** The highest account-state sequence received. Its own cursor, its own table. */
  lastStateSeq?: number
  /** This device shares its whole account, not only the log. Set by showing or using a transfer QR. */
  accountLinked?: boolean
  /** The log was re-sent once, to correct sessions an older version mirrored before they ended. */
  logResent?: boolean
}

/** Stat points the hunter has assigned by hand. One row, id `state`. */
export const AllocationSchema = z.object({
  id: z.literal('state'),
  allocated: StatBlockSchema,
  updatedAt: z.number(),
})
export type Allocation = z.infer<typeof AllocationSchema>

/** Days the hunter declared as illness or travel, for the forgiveness rules. */
export const DeclaredAbsenceSchema = z.object({
  dayKey: DayKeySchema,
  reason: z.enum(['illness', 'travel']),
  declaredAt: z.number(),
})
export type DeclaredAbsence = z.infer<typeof DeclaredAbsenceSchema>

/** Progress through the Demon Castle and other one-off counters. */
export const ProgressSchema = z.object({
  id: z.literal('state'),
  towerFloorCleared: z.number(),
  gatesCleared: z.number(),
  redGatesCleared: z.number(),
  dailyQuestsCompleted: z.number(),
  gold: z.number(),
  restTokens: z.number(),
  restTokensMonth: z.string(),
  lastDeloadDayKey: z.string().nullable(),
  trainingStartDayKey: z.string().nullable(),
  /** When the first-launch Double Dungeon sequence was seen, by completion or
   *  skip — both count. `null` means it has never run. */
  doubleDungeonSeenAt: z.number().nullable().default(null),
  /** When the bodyweightFactor tonnage correction was announced. `null` means
   *  it has never shown — see commit 5ce8d44. */
  bodyweightFactorAnnouncedAt: z.number().nullable().default(null),
  updatedAt: z.number(),
})
export type Progress = z.infer<typeof ProgressSchema>

export class SystemDatabase extends Dexie {
  exercises!: EntityTable<Exercise, 'id'>
  routines!: EntityTable<Routine, 'id'>
  sessions!: EntityTable<SessionLog, 'id'>
  sets!: EntityTable<SetLog, 'id'>
  bodyMetrics!: EntityTable<BodyMetric, 'id'>
  quests!: EntityTable<QuestLog, 'id'>
  shadows!: EntityTable<Shadow, 'id'>
  titles!: EntityTable<Title, 'id'>
  personalRecords!: EntityTable<PersonalRecord, 'id'>
  profile!: EntityTable<Profile, 'id'>
  settings!: EntityTable<Settings, 'id'>
  allocation!: EntityTable<Allocation, 'id'>
  progress!: EntityTable<Progress, 'id'>
  absences!: EntityTable<DeclaredAbsence, 'dayKey'>
  outbox!: EntityTable<OutboxEntry, 'id'>
  syncState!: EntityTable<SyncState, 'id'>
  identity!: EntityTable<StoredIdentity, 'id'>
  stateVersions!: EntityTable<StateVersion, 'id'>

  constructor(name = 'solo-leveling-system') {
    super(name)

    this.version(1).stores({
      exercises: 'id, name, pattern',
      routines: 'id, dayOfWeek',
      sessions: 'id, dayKey, startedAt, routineId',
      // The compound index is what makes "the last time I did this exercise"
      // a single indexed range query rather than a scan of every set ever.
      sets: 'id, sessionId, exerciseId, [exerciseId+completedAt], completedAt',
      bodyMetrics: 'id, dayKey, recordedAt',
      quests: 'id, dayKey, type, status',
      shadows: 'id, exerciseId, rank',
      titles: 'id, earnedAt',
      personalRecords: 'id, exerciseId, achievedAt',
      profile: 'id',
      settings: 'id',
      allocation: 'id',
      progress: 'id',
      absences: 'dayKey',
      outbox: 'id, table, createdAt',
      syncState: 'id',
      identity: 'id',
    })

    // Adds an index on SetLog.substitutedFor, for a future "how often did I
    // substitute this exercise" query. See commit 9de7140. Every other table
    // carries its v1 definition forward unchanged, per Dexie's own versioning
    // model.
    this.version(2).stores({
      sets: 'id, sessionId, exerciseId, [exerciseId+completedAt], completedAt, substitutedFor',
    })

    this.version(3).stores({ stateVersions: 'id' })
  }
}

/** One database per tab, which is why this is a module-level singleton. */
export const db = new SystemDatabase()
