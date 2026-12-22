/**
 * The Worker. A sync mirror and one daily push, and nothing else.
 *
 * It does not compute progression, it does not hold state the client depends
 * on, and it never becomes a dependency: with this Worker unreachable the app
 * still logs sessions, still computes targets, and still levels up.
 *
 * Written against the free plan's 10 ms CPU budget per invocation, so there is
 * no password hashing, no large JSON transform, and a hard cap on the number of
 * rows and D1 statements per request.
 */
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import * as z from 'zod'
import { authenticate } from './identity'
import {
  MAX_PAYLOAD_BYTES,
  MAX_RESPONSE_BYTES,
  MAX_ROWS_PER_REQUEST,
  MAX_ROWS_RETURNED,
  RATE_MAX_REQUESTS,
  RATE_WINDOW_SECONDS,
  ROWS_PER_STATEMENT,
  TRANSFER_TTL_MS,
} from './limits'
import { sendDailyQuestPush } from './push'

export interface Env {
  DB: D1Database
  ASSETS: Fetcher
  /** Set with `wrangler secret put`. Never present in the client bundle. */
  VAPID_PRIVATE_KEY?: string
  /** Public by design; the client needs it to subscribe. */
  VAPID_PUBLIC_KEY?: string
  VAPID_SUBJECT?: string
}

const app = new Hono<{ Bindings: Env; Variables: { hunterId: string } }>()

/* ------------------------------------------------------------------ */
/* Validation at the boundary                                          */
/* ------------------------------------------------------------------ */

/**
 * The Worker validates the envelope and treats each row as an opaque,
 * pre-serialised string. It deliberately does not re-validate the shape of a
 * session or a set: the client that wrote the row already did, the client
 * that reads it back validates again, and a schema copy here would be a
 * second definition to keep in step. Storing the row verbatim rather than as
 * a parsed object tree means the Worker never spends CPU re-serialising data
 * it never reads.
 */
const RowSchema = z.object({
  id: z.string().min(1).max(200),
  json: z.string().min(2).max(MAX_PAYLOAD_BYTES),
})

/** Mirrors `ACCOUNT_TABLES` in `src/db/db.ts`; `limits.test.ts` holds them together. */
export const STATE_KINDS = [
  'profile',
  'settings',
  'progress',
  'allocation',
  'quests',
  'shadows',
  'titles',
  'absences',
] as const

/** `base` is the version this device last saw: 0 for none, -1 to replace whatever is there. */
const StateRowSchema = RowSchema.extend({
  kind: z.enum(STATE_KINDS),
  base: z.number().int().min(-1),
})

const SyncRequestSchema = z.object({
  since: z.number().int().nonnegative().default(0),
  changes: z
    .object({
      sessions: z.array(RowSchema).default([]),
      sets: z.array(RowSchema).default([]),
      bodyMetrics: z.array(RowSchema).default([]),
    })
    .default({ sessions: [], sets: [], bodyMetrics: [] }),
  /** Absent from a client that predates account state, which is then sent none. */
  state: z
    .object({
      since: z.number().int().nonnegative(),
      rows: z.array(StateRowSchema).default([]),
    })
    .optional(),
})

const HexIdSchema = z.string().regex(/^[0-9a-f]{64}$/)
const TransferSchema = z.object({ id: HexIdSchema, payload: z.string().min(1).max(500) })
const ClaimSchema = z.object({ id: HexIdSchema })

const SubscribeSchema = z.object({
  subscription: z.object({
    endpoint: z.url().max(1000),
    keys: z.object({
      p256dh: z.string().min(1).max(500),
      auth: z.string().min(1).max(500),
    }),
  }),
})

const UnsubscribeSchema = z.object({ endpoint: z.url().max(1000) })

/* ------------------------------------------------------------------ */
/* Middleware                                                          */
/* ------------------------------------------------------------------ */

app.use('/api/*', async (c, next) => {
  // No request body is ever logged. Bodies carry bodyweight, waist
  // measurements and body-fat readings, which is health data.
  await next()
  c.header('Cache-Control', 'no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'no-referrer')
})

/** Health check needs no identity, so it sits above the auth middleware. */
app.get('/api/health', (c) => c.json({ ok: true }))

/**
 * Turns the bearer token into a hunter id and applies the rate limit. Every
 * authenticated route goes through here, so neither step can be forgotten on a
 * route added later.
 */
const authGuard = createMiddleware<{ Bindings: Env; Variables: { hunterId: string } }>(
  async (c, next) => {
    const hunterId = await authenticate(c.req.raw)
    if (!hunterId) {
      return c.json({ error: 'A valid Hunter License Key is required.' }, 401)
    }
    c.set('hunterId', hunterId)

    if (await consumeRateLimit(c.env.DB, hunterId)) {
      return c.json({ error: 'Too many requests. Try again shortly.' }, 429)
    }

    await next()
    return undefined
  },
)

app.use('/api/sync', authGuard)
app.use('/api/push/*', authGuard)
app.use('/api/transfer', authGuard)

/**
 * Fixed-window counter. A fixed window rather than a sliding one because it is
 * two statements instead of a scan, and this is a single-user mirror where the
 * limit exists to bound abuse rather than to shape traffic precisely.
 */
async function consumeRateLimit(db: D1Database, hunterId: string): Promise<boolean> {
  const windowStart = Math.floor(Date.now() / 1000 / RATE_WINDOW_SECONDS) * RATE_WINDOW_SECONDS

  const row = await db
    .prepare(
      `INSERT INTO rate_limits (hunter_id, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT (hunter_id, window_start) DO UPDATE SET count = count + 1
       RETURNING count`,
    )
    .bind(hunterId, windowStart)
    .first<{ count: number }>()

  return (row?.count ?? 0) > RATE_MAX_REQUESTS
}

/* ------------------------------------------------------------------ */
/* Sync                                                                */
/* ------------------------------------------------------------------ */

type RowKind = 'session' | 'set' | 'bodyMetric'

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += ROWS_PER_STATEMENT) out.push(items.slice(i, i + ROWS_PER_STATEMENT))
  return out
}

app.post('/api/sync', async (c) => {
  const hunterId = c.get('hunterId')

  const parsed = SyncRequestSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json({ error: 'Malformed sync request.' }, 400)
  }
  const { since, changes, state } = parsed.data
  const stateRows = state?.rows ?? []

  const incoming: { kind: RowKind; row: { id: string; json: string } }[] = [
    ...changes.sessions.map((row) => ({ kind: 'session' as const, row })),
    ...changes.sets.map((row) => ({ kind: 'set' as const, row })),
    ...changes.bodyMetrics.map((row) => ({ kind: 'bodyMetric' as const, row })),
  ]

  if (incoming.length + stateRows.length > MAX_ROWS_PER_REQUEST) {
    return c.json(
      {
        error: `Too many rows in one request. Send at most ${MAX_ROWS_PER_REQUEST}.`,
        maxRows: MAX_ROWS_PER_REQUEST,
      },
      413,
    )
  }

  // The response is built by concatenating stored payloads verbatim, which is
  // only safe if every payload in D1 is well-formed JSON. Zod already bounded
  // the size and type of `json`; this confirms it actually parses, so a
  // malformed row can never wedge a future pull for this hunter. The parsed
  // value is discarded, except for whether a session has ended.
  const endedSessions: { id: string; json: string }[] = []
  try {
    for (const { kind, row } of incoming) {
      const value = JSON.parse(row.json) as { endedAt?: unknown } | null
      if (kind === 'session' && typeof value?.endedAt === 'number') endedSessions.push(row)
    }
    for (const row of stateRows) JSON.parse(row.json)
  } catch {
    return c.json({ error: 'Malformed sync request.' }, 400)
  }

  const now = Date.now()
  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO hunters (hunter_id, created_at, last_seen_at) VALUES (?, ?, ?)
       ON CONFLICT (hunter_id) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
    ).bind(hunterId, now, now),
  ]

  // A session is the one log row that legitimately arrives twice, open and then
  // ended. Dropping the stale copy lets the insert below store the finished one
  // under a new sequence number, so devices that already pulled the open copy
  // are sent the correction. An open copy never replaces anything.
  for (const chunk of chunks(endedSessions)) {
    const stale = chunk.map(() => '(row_id = ? AND payload <> ?)').join(' OR ')
    statements.push(
      c.env.DB.prepare(`DELETE FROM events WHERE hunter_id = ? AND kind = 'session' AND (${stale})`).bind(
        hunterId,
        ...chunk.flatMap((row) => [row.id, row.json]),
      ),
    )
  }

  // Rows go in as multi-row statements so a couple of hundred rows costs a
  // handful of the 50 queries allowed per invocation rather than all of them.
  for (const chunk of chunks(incoming)) {
    const placeholders = chunk.map(() => '(?, ?, ?, ?, ?)').join(', ')
    const bindings: unknown[] = []
    for (const { kind, row } of chunk) {
      bindings.push(hunterId, kind, row.id, row.json, now)
    }
    statements.push(
      c.env.DB.prepare(
        `INSERT INTO events (hunter_id, kind, row_id, payload, created_at)
         VALUES ${placeholders}
         ON CONFLICT (hunter_id, kind, row_id) DO NOTHING`,
      ).bind(...bindings),
    )
  }

  // Same shape for account state: remove the version this device last saw, then
  // insert. If someone else has replaced it since, nothing is removed, the
  // insert is ignored, and the pull below sends the winner back.
  for (const chunk of chunks(stateRows)) {
    const seen = chunk.map(({ base }) => `(kind = ? AND row_id = ?${base === -1 ? '' : ' AND seq = ?'})`).join(' OR ')
    statements.push(
      c.env.DB.prepare(`DELETE FROM account_state WHERE hunter_id = ? AND (${seen})`).bind(
        hunterId,
        ...chunk.flatMap(({ kind, id, base }) => (base === -1 ? [kind, id] : [kind, id, base])),
      ),
      c.env.DB.prepare(
        `INSERT INTO account_state (hunter_id, kind, row_id, payload, updated_at)
         VALUES ${chunk.map(() => '(?, ?, ?, ?, ?)').join(', ')}
         ON CONFLICT (hunter_id, kind, row_id) DO NOTHING`,
      ).bind(...chunk.flatMap(({ kind, id, json }) => [hunterId, kind, id, json, now])),
    )
  }

  if (statements.length > 1) await c.env.DB.batch(statements)
  else await statements[0]!.run()

  // Rows the caller has not seen. Scoped to this hunter, so the global sequence
  // is a strictly increasing subsequence from the caller's point of view.
  const { results } = await c.env.DB.prepare(
    `SELECT seq, kind, payload FROM events
     WHERE hunter_id = ? AND seq > ?
     ORDER BY seq ASC LIMIT ?`,
  )
    .bind(hunterId, since, MAX_ROWS_RETURNED)
    .all<{ seq: number; kind: RowKind; payload: string }>()

  // Every stored payload was checked as valid JSON on the way in, so the
  // response is built by concatenation rather than parse-then-reserialise.
  const sessions: string[] = []
  const sets: string[] = []
  const bodyMetrics: string[] = []
  let highestSeq = since
  let responseBytes = 0
  let truncated = false

  for (const result of results ?? []) {
    // A row cap alone does not bound CPU: this also stops once the response
    // would get too large to build inside the CPU budget. The sequence cursor
    // only advances for rows actually emitted, so the next pull resumes
    // exactly here — no row is skipped and none is sent twice.
    if (responseBytes + result.payload.length > MAX_RESPONSE_BYTES) {
      truncated = true
      break
    }
    if (result.kind === 'session') sessions.push(result.payload)
    else if (result.kind === 'set') sets.push(result.payload)
    else bodyMetrics.push(result.payload)
    responseBytes += result.payload.length
    highestSeq = result.seq
  }

  const hasMore = truncated || (results?.length ?? 0) === MAX_ROWS_RETURNED

  let stateBody = ''
  if (state) {
    const { results: found } = await c.env.DB.prepare(
      `SELECT seq, kind, row_id, payload FROM account_state
       WHERE hunter_id = ? AND seq > ?
       ORDER BY seq ASC LIMIT ?`,
    )
      .bind(hunterId, state.since, MAX_ROWS_RETURNED)
      .all<{ seq: number; kind: string; row_id: string; payload: string }>()

    const out: string[] = []
    let stateSeq = state.since
    let stateTruncated = false
    for (const row of found ?? []) {
      if (responseBytes + row.payload.length > MAX_RESPONSE_BYTES) {
        stateTruncated = true
        break
      }
      out.push(`{"seq":${row.seq},"kind":"${row.kind}","id":${JSON.stringify(row.row_id)},"row":${row.payload}}`)
      responseBytes += row.payload.length
      stateSeq = row.seq
    }
    const stateHasMore = stateTruncated || (found?.length ?? 0) === MAX_ROWS_RETURNED
    stateBody = `,"state":{"seq":${stateSeq},"hasMore":${stateHasMore},"rows":[${out.join(',')}]}`
  }

  const body =
    `{"seq":${highestSeq},"received":${incoming.length},"hasMore":${hasMore},"rows":{` +
    `"sessions":[${sessions.join(',')}],` +
    `"sets":[${sets.join(',')}],` +
    `"bodyMetrics":[${bodyMetrics.join(',')}]}${stateBody}}`

  return new Response(body, { headers: { 'content-type': 'application/json' } })
})

/* ------------------------------------------------------------------ */
/* Moving an account to another device                                 */
/* ------------------------------------------------------------------ */

/** Stores the encrypted key behind a transfer QR, replacing this hunter's last one. */
app.post('/api/transfer', async (c) => {
  const parsed = TransferSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Malformed transfer.' }, 400)

  const expiresAt = Date.now() + TRANSFER_TTL_MS
  await c.env.DB.prepare(
    `INSERT INTO transfers (hunter_id, id, payload, expires_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (hunter_id) DO UPDATE SET
       id = excluded.id, payload = excluded.payload, expires_at = excluded.expires_at`,
  )
    .bind(c.get('hunterId'), parsed.data.id, parsed.data.payload, expiresAt)
    .run()

  return c.json({ expiresAt })
})

/**
 * Hands the encrypted key over once. Unauthenticated because the caller has no
 * account yet; the id is 256 bits derived from the QR, so knowing it is the
 * proof, and what comes back is useless without the rest of the QR.
 */
app.post('/api/transfer/claim', async (c) => {
  const parsed = ClaimSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Malformed claim.' }, 400)

  const row = await c.env.DB.prepare(`DELETE FROM transfers WHERE id = ? RETURNING payload, expires_at`)
    .bind(parsed.data.id)
    .first<{ payload: string; expires_at: number }>()
  if (!row || row.expires_at < Date.now()) {
    return c.json({ error: 'This code has expired or was already used.' }, 410)
  }
  return c.json({ payload: row.payload })
})

/* ------------------------------------------------------------------ */
/* Push subscription                                                   */
/* ------------------------------------------------------------------ */

app.get('/api/push/key', (c) => {
  // The public key is public by definition. Served rather than baked into the
  // bundle so a key rotation does not need a rebuild.
  const key = c.env.VAPID_PUBLIC_KEY
  if (!key) return c.json({ error: 'Push is not configured on this deployment.' }, 503)
  return c.json({ publicKey: key })
})

app.post('/api/push/subscribe', async (c) => {
  const hunterId = c.get('hunterId')
  const parsed = SubscribeSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Malformed subscription.' }, 400)

  const { subscription } = parsed.data
  await c.env.DB.prepare(
    `INSERT INTO push_subscriptions
       (endpoint, hunter_id, p256dh, auth, created_at, failure_count)
     VALUES (?, ?, ?, ?, ?, 0)
     ON CONFLICT (endpoint) DO UPDATE SET
       hunter_id = excluded.hunter_id,
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       failure_count = 0`,
  )
    .bind(subscription.endpoint, hunterId, subscription.keys.p256dh, subscription.keys.auth, Date.now())
    .run()

  return c.json({ ok: true })
})

app.post('/api/push/unsubscribe', async (c) => {
  const hunterId = c.get('hunterId')
  const parsed = UnsubscribeSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Malformed request.' }, 400)

  await c.env.DB.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ? AND hunter_id = ?`)
    .bind(parsed.data.endpoint, hunterId)
    .run()

  return c.json({ ok: true })
})

/**
 * Deletes everything the mirror holds for this hunter. The device keeps its own
 * copy, so this removes the mirror rather than the training history.
 */
app.post('/api/forget-me', async (c) => {
  const hunterId = await authenticate(c.req.raw)
  if (!hunterId) return c.json({ error: 'A valid Hunter License Key is required.' }, 401)

  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM events WHERE hunter_id = ?`).bind(hunterId),
    c.env.DB.prepare(`DELETE FROM account_state WHERE hunter_id = ?`).bind(hunterId),
    c.env.DB.prepare(`DELETE FROM transfers WHERE hunter_id = ?`).bind(hunterId),
    c.env.DB.prepare(`DELETE FROM push_subscriptions WHERE hunter_id = ?`).bind(hunterId),
    c.env.DB.prepare(`DELETE FROM rate_limits WHERE hunter_id = ?`).bind(hunterId),
    c.env.DB.prepare(`DELETE FROM hunters WHERE hunter_id = ?`).bind(hunterId),
  ])

  return c.json({ ok: true })
})

app.all('/api/*', (c) => c.json({ error: 'No such endpoint.' }, 404))

export default {
  fetch: app.fetch,

  /**
   * The daily quest nudge. Runs every fifteen minutes and sends to whichever
   * subscriptions have reached their chosen local time in this window, so one
   * cron trigger serves every timezone.
   */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(sendDailyQuestPush(env))
  },
} satisfies ExportedHandler<Env>
