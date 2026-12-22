# Infrastructure

What runs where, what each thing costs, and the budget that keeps it free. Written for a developer
picking this up cold.

Every Cloudflare figure below was checked against the official documentation on **2026-09-03**.
These numbers move, so re-check before relying on them, and update this file when you do.

---

## 1. The shape of the thing

```
Your phone
├── The app                 React PWA, installed to the Home Screen
├── IndexedDB               THE SOURCE OF TRUTH. All training data lives here.
└── Service worker          Precached shell, and composes the notification text

Cloudflare (one Worker, one deploy)
├── Static Assets           The React shell. Free, unlimited, and not counted as requests.
├── Worker script           /api/* only. A sync mirror and one daily push. Nothing else.
├── D1 (SQLite)             The mirror of the event log, plus rate-limit counters
└── Cron Trigger            One invocation a day: the reminder notification
```

The single most important property: **the server is a mirror, never a dependency.** With
Cloudflare unreachable the app still logs sessions, still computes what to lift next, still levels
up. If a change would break that, the change is wrong.

---

## 2. The billing model: nothing here can charge you

This is the most important property of the architecture, and it was a deliberate choice rather
than luck.

Cloudflare's free services fail in two completely different ways when you exceed a limit. Most of
them **hard-fail**: Workers returns error 1027 past its daily request limit, and D1 starts
returning errors on queries until the counter resets. Unpleasant for an hour, and free.

**R2 was the exception. It bills instead of blocking**, with no throttle, rounding *up* to the next
whole unit — one operation past a million is invoiced as two million. And there is no hard spend cap
anywhere in Cloudflare. The only feature is "Budget alerts", and the documentation is blunt about
it: *"Budget alerts are informational only. They do not pause or cap usage."*

R2 existed in this design for exactly one thing: mirroring progress photos. Those photos fed
nothing — no experience, no rank, no stats, no progression. Nothing in the engine ever read them.
So the only service capable of producing a bill was carrying the least valuable feature in the app.

**That feature was cut, and R2 with it.** Every remaining service — Workers, Static Assets, D1,
Cron Triggers — hard-fails against a free-tier limit. The worst case across the entire stack is now
"a feature stops working until midnight UTC", never an invoice.

Two notes to keep it that way:

- **Do not add R2, KV-with-paid-limits, Durable Objects, Workflows, or Queues without revisiting
  this section.** Of those, Workflows now bills for steps and storage, and R2 bills on overage. The
  rest hard-fail, but each one is a new dimension to reason about.
- **If your Cloudflare account still carries an R2 subscription from enabling it, you can remove
  it.** Unused R2 costs nothing, so this is tidiness rather than urgency — but with no R2
  subscription the account has no usage-based service at all, which is a cleaner place to stand.

## 3. The resource budget

Our caps are deliberately far below the Cloudflare allowance. The gap is not timidity — it is the
margin that absorbs a bug, a retry loop, or a leaked licence key before it becomes money.

### Workers

| Resource | Cloudflare free | Our cap | Expected real use | Over-limit behaviour |
|---|---|---|---|---|
| Requests | 100,000/day | 300/day client-side cap (M6) | ~50/day | Hard-fails, no bill |
| CPU per invocation | **10 ms** | design target 3 ms | **P50 3.08 ms, P99 10.82 ms — measured 2026-09-06** | Request killed |
| External (`fetch()`) subrequests per invocation | **50** | — | 0 (the Worker makes no outbound `fetch()` calls) | Request fails |
| Internal-service (D1/KV/R2) subrequests per invocation | **1,000** | 32 | 4–32 (D1 statements; cron run: 12) | Request fails |
| Memory per isolate | 128 MB, **shared across concurrent requests** | never buffer >64 KB | streaming | Isolate recycled |
| Script size | 3 MB gzipped | 1 MB gzipped | **94.76 KiB measured** | Deploy rejected |
| Global scope startup | 1 second | — | trivial | Deploy rejected |
| Cron Triggers | 5 per account | 1 | 1 | — |
| Cron invocations | counted as requests | 1/day | 1/day | Hard-fails, no bill |

The ~50 requests a day is a normal training day's `/api/sync` traffic (foreground, after a gate,
and manual triggers, coalesced — see M6) plus a handful of cron invocations. The documentation does
not actually say whether cron invocations count as requests, so we assume they do and budget
accordingly. See section 4 for why that number is one a day and not ninety-six. M6 also added a
300/day client-side cap, persisted across reloads, so a coalescing bug or a retry loop stops itself
long before it could threaten the platform's 100,000.

Three of these are tighter than they look:

- **CPU is 10 ms and it applies to the cron handler too.** Waiting on I/O is free, so what matters
  is arithmetic and cryptography, not database round-trips. The measured P99 above sits over the
  limit on a small sample (19 requests) that is probably one or two of `/api/sync`'s heaviest
  pushes — the row batching (`ROWS_PER_STATEMENT = 16`) is the lever if this recurs under real
  multi-device traffic, not yet proven necessary from one measurement.
- **"Subrequests" is two separate caps, not one**, and conflating them was a mistake this document
  made until M4 commit 3. Cloudflare's platform limit splits it: 50 per invocation for external
  `fetch()` calls, and a separate 1,000 per invocation for internal-service calls — D1, KV, R2 —
  per Cloudflare's own changelog: *"Workers on the free plan remain limited to 50 external
  subrequests and 1,000 subrequests to Cloudflare services per invocation."* This Worker makes no
  outbound `fetch()` calls at all, so the 50 figure is not a constraint here; every D1 statement
  this Worker issues counts against the 1,000, and a sync request costs a handful, so it sits
  nowhere near either limit. (The Workers GraphQL Analytics `subrequests` metric is narrower still —
  `fetch()`-only — so it reads 0 even for a request that queried D1 several times; that field
  cannot be used to check D1 usage one way or the other.)
- **128 MB is per isolate, not per request**, and one isolate serves many concurrent requests. So
  per-request memory has to be a small fraction of it. Hence streaming.

**The client bundle is a separate number from the Worker's script size**, and not subject to that
3 MB limit at all — it is a static asset, served free and unlimited, never touching the Worker's
invocation budget. M2 set a **≤ 200 KB gzipped** target for the initial route, carried over from
public-website conventions where every visitor pays the download. **This app is an installed,
Workbox-precached PWA with one user** — the bundle is paid once at install and once per deploy, never
per session — so M4 commit 3 replaced that borrowed number with one derived from what actually costs
the user anything: time to a usable app on first launch, on a throttled connection.

Lighthouse's Slow 4G profile (1.6 Mbps, ~150–160 KB/s real throughput after protocol overhead) is the
baseline. **Budget: install completes in under 3 seconds on Slow 4G — about 480 KB gzipped.**

Measured 2026-09-06, via `vite build`'s own reporter, after M4 commit 3 removed `motion` (84 KB
gzipped in isolation for one component's one-time fade — see the M4 plan's H2 correction):
**192.79 KB JS + 5.88 KB CSS + 2.20 KB `workbox-window` ≈ 200.87 KB gzipped total, about 1.3 seconds
on Slow 4G** — under half the budget. The standards table (252 rows, ~15.5 KB raw) is bundled rather
than fetched so rank works offline on first run; at under half budget there is no pressure to move it.

### D1

| Resource | Cloudflare free | Our cap | Expected real use |
|---|---|---|---|
| Rows written | 100,000/day | none needed | ~100/day |
| Rows read | 5,000,000/day | none needed | a few thousand/day |
| Storage | 500 MB per database, 5 GB per account | 100 MB | ~12 MB after four years |
| Queries per invocation | **50** | 32 | 4–32 |
| **Bound parameters per query** | **100** | **80** | 80 |
| Max SQL statement | 100 KB | ~65 KB (16 rows × 4 KB + overhead) | ~5 KB |
| Max row size | 2 MB | 4 KB per payload (`MAX_PAYLOAD_BYTES`) | ~250 bytes |
| Databases | 10 | 1 | 1 |

The bound-parameter limit of 100 is the one that bites. A multi-row insert of 20 rows at five
columns each is exactly 100 parameters — sitting precisely on a hard limit with no headroom. We
insert **16 rows per statement (80 parameters)** instead.

One D1 subtlety worth internalising: **"rows read" counts rows scanned, not rows returned.** A
query that filters an unindexed column over 5,000 rows costs 5,000 rows read even if it returns
one. Every query in this app filters on an indexed column, and every response carries
`meta.rows_read` so it can be measured rather than assumed.

### Nothing else

There is no R2, no KV, no Durable Objects, no Queues and no Workflows in this design. That is the
budget: four services, all of which fail closed.

The one guard still worth keeping is a test that asserts our own configured bounds — rows per sync
request, bound parameters per statement, subscriptions per cron run — sit under the documented
Cloudflare limits, with those limits written as literals. It caught the 100-parameter problem once
already, and it will catch the next person who raises a constant without checking.

---

## 4. Why the daily reminder uses a Cron Trigger and not a queue

Cron exists in this product for exactly one reason: sending the daily reminder notification while
the app is closed. Nothing else uses it. Everything the reminder needs is already on the device —
the quest is generated deterministically client-side and the service worker composes the
notification text from IndexedDB — so the server contributes no content. It is purely a doorbell.

That raises a fair question, since a recurring timer is a poor fit for "fire once at a chosen local
time". Every Cloudflare option was checked against current documentation on 2026-09-03:

| Option | Free? | One-off event? | Cost for one daily reminder |
|---|---|---|---|
| **Cron Trigger** | Yes, 5 per account | **No**, recurring only | 1 invocation/day, fixed schedule |
| Durable Object alarm | Yes, SQLite-backed only | Yes, exact timestamp | 1 request/day |
| Workflows `sleepUntil` | Yes | Yes, up to 365 days | ~3 steps/day, no CPU while asleep |
| Queues `delaySeconds` | Yes, since Feb 2026 | Yes, but **24 h maximum delay** | ~3 operations/day |

**Decision: a single daily Cron Trigger.** Reasons, in order of weight:

1. **It cannot run away.** A cron schedule is fixed and external to our code, so a bug in the
   handler cannot make it fire more often. Every one-off primitive schedules its own successor,
   which is the shape that can tight-loop.
2. **One invocation a day, not ninety-six.** The original design polled every fifteen minutes so it
   could approximate an arbitrary user-chosen local time — 95 of those 96 runs did nothing. A
   personal app in a single timezone needs one cron at the UTC time matching the local morning.
   That deletes the polling logic entirely.
3. **No new machinery.** A Durable Object means a new class, a binding, a config migration, and the
   hibernation and constructor pitfalls that come with alarms. Workflows adds a second billable
   dimension — step and storage billing began 10 August 2026 — which is exactly what we are trying
   not to acquire.

**Queues was rejected on a concrete number.** Its maximum delay is 24 hours and free-plan message
retention is also 24 hours, which is precisely our reminder period. There is no headroom in either
figure, so a daily self-re-enqueue would sit permanently on two separate cliff edges.

**Two web-platform routes that would remove the server entirely do not work.** The Notification
Triggers API, which would have scheduled a local notification with no server at all, was abandoned
— Chrome's own documentation says *"The development of Notification Triggers API… has ended."* And
Periodic Background Sync enforces a minimum gap of at least twelve hours and modulates frequency by
a site-engagement score, so it cannot deliver at a chosen time of day. It is a "freshen content
sometime today" primitive, not a scheduler.

**The upgrade path, if it is ever wanted.** The one real cost of cron is that the reminder time is
fixed at deploy rather than configurable in the app. If that becomes annoying, either run the cron
hourly and fire only in the matching hour (24 invocations a day, still a quarter of the original),
or move to a Durable Object alarm. If we ever do move, two guards are mandatory: compute the next
alarm from the next calendar occurrence rather than `now + 24h`, and keep the existing
twelve-hour minimum between sends, so that even a self-rescheduling bug cannot spam notifications.

Worth knowing for the record: on the free plan, none of these can produce a bill. Workers, D1,
Durable Objects and Queues all hard-fail against a daily cap. A runaway loop costs a broken feature
for a day, not an invoice. The reason to avoid one is that it would spam notifications, which the
twelve-hour guard already prevents.

## 5. Why the Worker is deliberately stupid

It moves bytes and counts things. It does not compute progression, hash passwords, render anything,
or hold state the client needs. That is not minimalism for its own sake — it is what keeps every
invocation inside 10 ms of CPU.

Concretely:

- **No password hashing.** Identity is SHA-256 over a random token, which costs microseconds.
  bcrypt or argon2 would blow the entire CPU budget on their own.
- **The Worker never parses or serialises row payloads.** The client sends each row pre-serialised
  as a string and the Worker stores that string; on read it hands the strings back and the client
  parses them. The Worker only ever escapes strings, never walks object graphs.
- **The daily push carries no payload at all.** A contentless push needs one ES256 signature; a
  push *with* a payload needs an ECDH key agreement, an HKDF derivation and an AES-GCM encryption
  per subscription. Since the service worker composes the notification text from the local database
  anyway, the payload was never doing anything. Removing it removes nearly all the cryptography
  from the cron path.
- **Every loop is bounded.** Rows per request, statements per batch, subscriptions per cron run.

---

## 6. Data flow

### Sync

Two things cross the network.

**The log**: sessions, sets, and body metrics. Append-only, so conflicts are close to impossible. A
correction is a new row that supersedes an old one, not an update. A session is sent only once it has
ended, and a finished copy replaces an open one an older app version mirrored.

**The rest of the account**: profile, settings, progress (gold, tower), allocation, quests, shadows,
titles, absences. These change in place, so each row carries the version (`seq`) it replaces and the
server refuses a stale one, sending back the winner. A phone unused for a month therefore cannot
overwrite the account. Shared only after a transfer QR has been shown or used on the device.

`PlayerState` — level, XP, stats, rank, fatigue — is **never synced**. Each device recomputes it
from the log. Storing it server-side would create a second truth that could disagree with the log.

```
POST /api/sync
  { since, changes: { sessions, sets, bodyMetrics: [ { id, json } ] },
    state?: { since, rows: [ { kind, id, json, base } ] } }
    -> { seq, hasMore, rows, state?: { seq, hasMore, rows: [ { seq, kind, id, row } ] } }
```

### Moving to another phone

Link → Move to another phone uploads everything, then shows a QR that is a link
(`/#pair=<code>`), so an ordinary camera opens it. The new phone downloads the whole account, stores
it in one transaction, and lands on the Status Window. No intro, no Awakening Test.

The code is not the Hunter License Key, because links stay in browser and camera history. Its
SHA-512 gives an id and an AES key; the server holds the secret encrypted under that key for ten
minutes, and hands it over once (`/api/transfer`, `/api/transfer/claim`, table `transfers`).

The client keeps an outbox table so log rows stay genuinely immutable rather than carrying a
"synced" flag.

### Identity

No accounts, no login screen. The client generates a random secret on first launch. The server
stores only its SHA-256 and scopes every row to that. The secret travels only as a bearer token.
The Hunter License Key is that secret in Crockford base32, 24 characters, which is what the user
saves. A second device receives it through a transfer code, above.

Losing the key means losing the mirror. The interface has to say so before it becomes a surprise.

## 7. Security posture

- **Nothing shipped to the browser is secret.** Every `VITE_`-prefixed variable, every string in
  the bundle, everything in the service worker cache is public. The VAPID *public* key is meant to
  be public and ships in the bundle; the private key exists only as a Worker secret.
- Secrets are set with `wrangler secret put`. `.env*` and `.dev.vars` are gitignored.
- The server stores `SHA-256(secret)`, never the secret.
- Rate limiting lives in **D1, not KV**, because KV allows only 1,000 writes a day and a rate
  limiter writes on every request.
- **Request bodies are never logged.** They carry bodyweight, waist measurements and body-fat
  readings, which is health data.
- The Content-Security-Policy lives in `public/_headers` rather than in Worker code, because
  navigation requests are served straight from the asset store and never reach the Worker.
- **GitHub secret scanning and push protection are not available** on a private repository without
  Advanced Security. The brief asks for them; the plan cannot deliver them at this repository
  visibility. What stands in for them: no secret is ever committed, and the ignore rules above.

---

## 8. Deploying

One-time, on your machine:

```sh
pnpm install
wrangler login
pnpm run setup          # creates the D1 database, generates VAPID keys, sets the
                        # Worker secrets, and writes the database id into wrangler.jsonc
pnpm run cf:migrate:remote
pnpm run deploy
```

After that, GitHub Actions deploys on every push to `main`, applying any new D1 migration first.
Migrations must therefore work with the Worker version already live. It needs two repository secrets,
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The token needs Workers Scripts: Edit, D1: Edit, and
Account Settings: Read. It does not need R2 or KV permissions.

### Local development

```sh
pnpm dev                          # the client, with hot reload
pnpm run cf:dev                   # the Worker and D1 simulated locally
pnpm run cf:migrate:local         # apply migrations to the local database
```

One trap, found the hard way: **`compatibility_date` must not be newer than the bundled runtime
supports.** Setting it to today's date broke `wrangler dev` with *"This Worker requires
compatibility date 2026-09-03, but the newest date supported by this server binary is
2026-09-02."* Keep it at a date the installed Wrangler can actually run, and it must stay at or
after 2026-08-04 for `nodejs_compat` to be enabled by default.

---

## 9. What has been verified, and what has not

Verified by running it:

- The Worker starts in the local runtime with `web-push` bundled and imported.
- `/api/health` returns `{"ok":true}`; an unauthenticated `/api/sync` returns 401.
- A full sync round trip works against local D1: rows push and come back on pull **byte-identical**
  to what was sent, deduplicate on resend with `seq` unchanged, a malformed row is rejected with
  400 before anything is written, and a different licence key sees nothing.
- The Worker's own bundle is 94.76 KiB gzipped, against a 3 MB limit.
- `pnpm run build` succeeds. The client's initial-route bundle is 200.87 KB gzipped — see section 3.
- **Actual CPU per invocation**, read from Workers GraphQL Analytics rather than estimated: P50
  3.08 ms, P99 10.82 ms over a window of real `/api/sync` traffic (M6's discovery and acceptance
  runs). To re-run: `POST` to `https://api.cloudflare.com/client/v4/graphql` with a query against
  `viewer.accounts(filter: {accountTag: $accountTag}).workersInvocationsAdaptive`, filtered by
  `scriptName: "solo-leveling"` and a `datetime_geq`/`datetime_leq` window, requesting
  `quantiles { cpuTimeP50 cpuTimeP99 }` — note `$accountTag` is typed `string!` (lowercase) in
  Cloudflare's schema, not `String!`.
- `pnpm run cf:dev` serves the built app: `/awaken` returns the shell through the SPA fallback and
  `/api/health` still reaches the Worker, confirmed against genuinely populated `dist/` output for
  the first time (M1 exercised this against an empty `dist/`).
- Onboarding completes both ways: every optional field blank (prefer-not-to-say, no standards
  table, physique skipped) landing on an *Unranked* status window, and every field answered landing
  on a ranked one. The Hunter Secret survives a reload and survives `clearAll()`.
- The Double Dungeon plays once per device and does not replay on reload; skipping it still marks
  it seen.
- 448 unit tests pass; all TypeScript projects typecheck.

**Not yet verified, and honestly flagged:**

- **A real push delivery.** The library bundles and imports, and the scheduling arithmetic is unit
  tested, but no notification has been delivered to a real device from this code.
- Whether cron invocations count toward the daily request limit. Undocumented, so we assume they
  do. At one invocation a day it makes no practical difference.
- **Installability and a real Lighthouse pass.** Icons are placeholders and the manifest has not
  been exercised on a device. M4.
- **Usable one-handed in a gym.** No test answers this; only actually using it does. M4.
