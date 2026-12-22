# TODO

Status key: `[ ]` todo · `[~]` in progress · `[x]` done · `[!]` blocked · `[-]` dropped

## Where everything stands — 2026-09-09

The whole picture in three tables. Detail for anything below is further down this file, or in the
plan named in the row.

### Milestones

| # | Module | State | What is left |
|---|---|---|---|
| M1 | Foundations and corrections | **Done** | — |
| M2 | App shell and the Awakening Test | **Done** | — |
| M3 | Session logging, rest timer, targets | **Done** | — |
| M4 | Installed, automated, measured | **Done** | Actions workflow landed 2026-09-09 and deployed on its first run. Only the phone checklist (install, Lighthouse, airplane mode) is left, and it needs a physical device |
| M5 | The game layer | **Done** | — |
| M6 | Sync and System Link | **Done** | — |
| M7 | The rest of the fantasy layer | **Done** | Split into M7 (eleven surfaces over a tested engine) and M7b |
| M7b | Shop, Job Change Quest, Reawakening Test | **Done** | — |
| M8 | Push notifications | **Parked** | Deliberately deferred until the rest of the platform is finished. The only unverified part of the stack, and the app is complete without it |
| M9 | Flavour text | **Done** | — |
| M10 | The Status Window, made faithful and readable | **Done** | — |
| M11 | The Hunter License, as the Association issues it | **Done** | Landed 2026-09-09. The card is a printed ID document now — light body, serif masthead, level plate, a 3x3 Category grid filled by class and titles, chip and barcode — because in the anime the License is issued by the Association and is deliberately *not* a System window; the rounded corners are the one deliberate exception to the app's square-corner rule (`system-visuals-plan.md` §2). `domain/license.ts` owns every field decision, pure and tested. Also fixed the four standing defects: the shared PNG now renders from a fixed-3x offscreen canvas, `document.fonts.ready` is awaited, the canvas carries `role="img"` plus an `aria-label`, and the redraw effect depends on individual stat values rather than the `total` object. A rename control under the card writes through the new `renameHunter` action. `Profile.hunterName`, entered as the Awakening's first step, is compulsory since 2026-09-09 — the schema field stays optional only so a profile stored before that requirement existed still parses |

### Features outside the milestone track

| Feature | State | Notes |
|---|---|---|
| Exercise substitution | **Done** | 8 commits, written and shipped the day a real gate needed it |
| System visuals and notifications | **Done** | lucide, `SystemMeter`, `SystemIcon`, `SegmentedRing`, two notification tiers |
| Indian club training | **Dropped** | Plan removed 2026-09-07; recoverable at `5eb04b3` if it comes back |
| Game-style click feedback and countdown tension | **Done**, landed 2026-09-09 | `useUiTapSound` (root.tsx) delegates one capture-phase click listener over the whole app — every button and link gets a synthesised tap tone plus a light haptic buzz, no per-component wiring. The rest timer's final ten seconds now tick once a second, pitch and volume escalating (`countdownUrgency`) into the existing expiry chime. Both respect `settings.soundEnabled`/`hapticsEnabled`, now exposed as an on/off pair on the Link screen ("System Feedback") — previously set but with no UI to change them |
| The Penalty Quest was never actually enforced | **Fixed**, landed 2026-09-10 | Found on a real device: the penalty announcement was a 6-second toast (too short to read), and worse, nothing ever displayed the issued Penalty Quest — it silently marked itself complete the instant the hunter finished an unrelated, unincreased fresh Daily Quest, so the surcharged reps `generatePenaltyQuest` computes were never actually owed by anything. Fixed: the announcement is now a `kind: 'window'` message: `PenaltyQuestPayload` gets its own `progress` field and a new `PenaltyQuestPanel` (reusing `DailyQuestPanel`'s row/stepper components) renders whenever one is outstanding, cleared only through a new `completePenaltyQuest` store action against its own items — never as a side effect of the regular Daily Quest |
| That fix crashed the whole page for a hunter with an already-issued penalty | **Fixed**, same day | The `progress` field above is new; a penalty row written by the code before it has none. `PenaltyQuestWindow` read `quest.progress[item.kind]` unconditionally, so an existing hunter's own pre-fix penalty threw `Cannot read properties of undefined (reading 'run')` the instant the new code loaded — a render-phase crash with no error boundary, blanking the whole app. Both read sites (`PenaltyQuestPanel`'s selector, `completePenaltyQuest`) now default a missing `progress` to `{}` |
| Summon-list pop-in on Shadow Army / Demon Castle / System Shop | **Fixed**, 2026-09-10 | Found on a real device: `Suspense fallback={null}` rendered inside the already-animating `SystemOverlay`, so content popped in a beat after the window opened — a visible layout shift, and it made the tap sound (which already fires on the click itself) read as tied to the content arriving rather than the tap. A prefetch-on-mount pass was tried first and didn't fully fix it — `React.lazy` always suspends for at least one commit the first time a lazy component renders, even against an already-cached chunk, since a dynamic `import()` never resolves synchronously. Fixed for real: `ShadowsPanel`, `TowerPanel` and `ShopPanel` are bundled normally now (each was under 1 KB gzipped — the split was never worth the timing risk), main chunk +0.55 KB gzipped. `HunterLicenseCard` stays lazy, on purpose (F9) — meaningfully larger, and not on the summon list |
| The same pop-in, on the Hunter License | **Fixed**, 2026-09-10 | Unlike the summon list, this chunk (7.7 KB gzipped) is worth keeping lazy (F9). Fix here is a skeleton, not un-lazying it: `HunterLicenseCardSkeleton` in `index.tsx` is the `Suspense` fallback, built from the real component's own classes for every element with a footprint — a placeholder sized to `CARD_WIDTH`/`CARD_HEIGHT` (384x240) standing in for the canvas, the same rename row and share button, disabled — so the window opens at its final height immediately instead of resizing when the real card swaps in. Measured in a real browser under artificial network latency: ~1-2 px difference between the skeleton's box and the loaded one, which is animation sub-pixel rounding, not a layout shift |
| Daily Quest run target capped at 2.5 km | **Changed**, 2026-09-10 | The canon 10 km at level 50 assumed a training arc, not a workday — user feedback: the time cost, not the effort, made it unworkable on a job schedule. `RUN_TARGET_CAP_METRES` (2,500) is enforced inside `tidyMetres()` in `domain/quests.ts`, so both the Daily Quest's run item and any Penalty Quest surcharge on it share the one cap; push-ups, sit-ups and squats are untouched and still scale to full canon by level 50 |
| Android install prompt, from a real user gesture | **Done**, landed 2026-09-10 | `domain/install.ts` decides *when* to ask (pure, tested), `platform/capabilities.ts`'s existing `promptInstall`/`canPromptInstall`/`onInstallAvailabilityChange` (present since M4 but never wired to anything) do the asking. Three surfaces: an always-on "Install App" row on the System Link screen; a one-time celebratory `InstallPrompt` window on Status once a hunter clears a first gate or reaches level 2, never re-shown; and a dismissible recurring banner on any later day after that, gated by a 7-day cooldown (`Settings.installPromptDismissedAt`) once declined. iOS never fires `beforeinstallprompt` at all — `isIOS()` swaps the Link-screen row for static "tap Share, then Add to Home Screen" instructions there, since there is no programmatic hook to offer. Verified in a real browser via a synthetic `beforeinstallprompt` dispatch: withheld on day one, appears day two, dismiss persists across reload, reappears after the cooldown |
| Every `detectAdvisories` structural gap closed in the seed week | **Done**, landed 2026-09-12 | `no-hip-hinge`, `hamstrings-below-mev`, `no-cuff-prehab`, `no-grip-work`, `no-unilateral-lower` and `push-leg-day-imbalance` all used to fire against the real seed routines; none do now. Added six prescribed exercises: Romanian Deadlift and Barbell Hip Thrust (Friday, the missing hinge and a dedicated glute driver), Cable External Rotation (Monday and Thursday, after each pressing block), Farmer's Carry (Tuesday, direct grip), Dumbbell Bulgarian Split Squat (Wednesday — deliberately the *second* squat/hinge/lunge day rather than a third exercise on Friday, since that is what actually closes the push-day-to-leg-day frequency gap), and Pallof Press (Wednesday, swapped in for Machine Abs Crunch — the week's core work was flexion-only). Also promoted Nordic Curl from the fallback library to prescribed (Friday): real injury-prevention evidence (Petersen et al. 2011) for a movement that was seeded but never actually programmed. Four new fallbacks (Dumbbell External Rotation, Dead Hang, Side Plank, Glute Bridge) exist only so `substitutesFor` has an equipment-free answer for the four muscles — rotator cuff, grip, obliques, glutes — that went from zero to exactly one prescribed exercise; `cable-external-rotation` and `farmers-carry` are still genuine bodyweight-only gaps (added to `substitution.test.ts`'s exception list, same as pull-ups) since cuff and carry work both need an implement. `advisories.test.ts` and `substitution.test.ts` updated to match — several of its assertions existed specifically to pin down the gaps this closes |
| Exercise help: how-to steps, common mistakes, and a muscle-map visual | **Done**, landed 2026-09-13 | A "?" next to every exercise on the live Gate screen (`gate.tsx`'s `ActiveBlockItem`, via the existing `HelpButton`) opens `ExerciseHelpModal` — a `SystemOverlay` showing the exercise's existing one-line `cue`, a new setup/steps/common-mistakes guide, and `MuscleMap`, a body diagram lit up by primary (bright) and secondary (dim) muscles. Guide copy lives in `content/exerciseGuides.ts`, keyed by exercise id rather than merged into the `Exercise` schema, covering all 41 *prescribed* exercises — fallback-library exercises are intentionally not covered yet (`ExerciseHelpModal` shows an honest "not written yet" rather than a placeholder for those); `exerciseGuides.test.ts` asserts every prescribed exercise has a guide and every guide resolves to a real id |
| The muscle-map diagram, replaced with a real anatomical atlas | **Done**, landed 2026-09-14 | The first version (above) hand-drew the body as flat rectangles — functional, but visibly blocky against a reference the hunter actually wanted matched. Replaced same-day with `components/anatomy/BodyMap.tsx` + two traced-anatomy SVGs (anterior/posterior, ~90 individually id'd regions), user-supplied. `muscleMapRegions.ts` maps this app's 20 `Muscle` values onto that atlas's region ids — 19 of them now light up a real traced shape (`rotator_cuff` included, via `rotator-cuff-infraspinatus-teres-region` — a region the rectangle version couldn't offer at all); only `cardio` still renders as a labelled badge, since it isn't a muscle. `MuscleMap.test.tsx` asserts every id this app references actually exists in the SVG it targets, in each direction, so a typo in the mapping fails a test rather than silently highlighting nothing. Found and fixed while integration-testing: `BodyMap`'s scoped-CSS-injection approach used a fixed `body-map-${view}` class rather than a per-instance one, so two mounted instances of the same view would cross-colour each other's muscles — invisible with the app's actual one-modal-at-a-time usage, but a real latent bug; fixed with `useId()`. The atlas is detailed enough that inlining both SVGs raw cost ~98 KB gzipped on the initial route (measured), so `ExerciseHelpModal` (and everything under it, including `MuscleMap`) is now lazy-loaded from the Gate screen the same way `HunterLicenseCard` already is (index.tsx) — initial-route cost back to ~217.6 KB gzipped, with the anatomy atlas paid for in its own 106.79 KB gzipped chunk only the first time a hunter actually opens a "?" |
| Same diagram: themed properly, and the anterior view's missing outlines | **Done**, landed 2026-09-14 | Two problems the first atlas pass left standing, found on review. First: every untouched region rendered in the source SVGs' own light grey/white — a clinical-chart palette, not this app's. Second: the anterior (front) view had no visible muscle boundaries at all, while the posterior (back) view did. Traced the second one into the actual source files rather than guessing: posterior gets its crisp lines from dedicated stroke-only `*-outline` paths (`anatomy-full-body-outline`, `trapezius-outline`, `latissimus-dorsi-outline`, `posterior-deltoid-outline`, `rotator-cuff-region-outline`) layered on top; anterior has no equivalent — its one `anatomy-outer-outline` id, isolated and rendered alone to check, turned out to be an unrelated foot-area shape, not a body outline. Rather than wait on new source art, both problems are fixed the same way, in code: `BodyMap` (`components/anatomy/BodyMap.tsx`) now takes optional `baseFill`/`baseStroke` props, emitted as one unconditional `.scope path { fill; stroke }` rule — lower CSS specificity than the existing per-muscle `#id path` override rules, so highlighted muscles still win on `fill`, and every region (highlighted or not) picks up the same stroke, on both views alike. `stroke-width` uses `vector-effect: non-scaling-stroke` since the source viewBox is ~600x1100 and a width specified in that space would round to sub-pixel at display size. `MuscleMap.tsx` supplies the actual theme values (`var(--color-panel-edge)` fill, a dimmed `var(--color-ink-faint)` stroke) — `BodyMap` itself stays palette-agnostic. Also addressed: the lazy-loaded `ExerciseHelpModal`'s `Suspense fallback={null}` meant tapping "?" did nothing visible until the chunk resolved. `ExerciseHelpModalSkeleton` (`gate.tsx`) now renders the real, non-lazy `SystemOverlay` chrome immediately — same title, same close control — with pulsing placeholder panels shaped like the real body, same construction as `HunterLicenseCardSkeleton` |
| Farmer's Carry doesn't train what actually produces grip strength | **Fixed**, landed 2026-09-14 | User audit: crushing grip force comes from the forearm flexors crossing the wrist (plus the thenar group), and a carry loads them isometrically at one fixed, already-shortened hand position — no stretch, and it never touches the extensors that stabilise the wrist so the flexors can transmit force at all. Checked the other six exercises added the same week against the same stretch-mediated-hypertrophy standard while at it: Romanian Deadlift, Nordic Curl and the Bulgarian Split Squat are all genuinely stretch-biased already (peak tension at long muscle length, the textbook cases); Cable External Rotation and Pallof Press aren't hypertrophy exercises by design (joint stability, anti-rotation) so the standard doesn't apply; Barbell Hip Thrust is honestly *shortened*-biased (peak glute tension at lockout) and stays anyway — it complements the RDL's stretch bias rather than contradicting it, and has the strongest EMG evidence of any common glute exercise. Fix: added **Wrist Curl** and **Reverse Wrist Curl** (Tuesday, after the carry) — both `primary: forearms`, both loaded from full wrist extension/flexion respectively, the actual stretched position for each direction. This also closed a gap that predates this fix and wasn't caught until now: `forearms` had zero primary-muscle exercises anywhere in the 41, only ever secondary. Farmer's Carry stays (real value for holding endurance and carryover), now genuinely complementary rather than the only thing touching grip. Deliberately not added: a thumb/thenar-specific movement (plate pinches) — `EquipmentSchema` has no "plate" tag, and seed.ts already documents leaving a plate-based exercise out for exactly that reason rather than mistagging it; extended that same precedent here instead of reversing it. `cable-wrist-curl` added as the equipment-free-of-dumbbell fallback for both (`substitution.test.ts`'s exception list, same treatment as cable-external-rotation/farmers-carry, since no bodyweight movement meaningfully loads wrist flexion/extension) |
| Grip work, refined again: radial-biased extension, and the thumb the carry/curls still missed | **Done**, landed 2026-09-14 | Second pass, prompted by a YouTube Short the hunter checked against the codebase's own standard rather than taken on faith. Two claims, two different evidence tiers, both honestly labelled as such: **(1)** Reverse Wrist Curl's cue now specifies extension biased toward the thumb side (radial deviation), not pure sagittal extension — a failing grip collapses toward flexion *and* ulnar deviation (a heavy suitcase pulling the wrist down and pinky-side), so training the exact opposite vector trains ECRL/ECRB specifically rather than spreading the work evenly across all three wrist extensors including ECU, the one least relevant to that failure direction. Sound biomechanical reasoning from grip-sport coaching practice, not a cited RCT — a different, still-legitimate evidence category from the stretch-mediated-hypertrophy meta-analyses behind the RDL/Nordic Curl calls, and said so rather than dressing it up as the same tier. **(2)** Added **Dumbbell Hub Pinch** (Tuesday, end of the block) for the thenar/thumb group (adductor pollicis, flexor pollicis brevis, opponens pollicis) — pinch grip is a genuinely distinct grip quality from the crush strength Farmer's Carry trains and the crossed-wrist muscles the curls train; neither touches it. This is a plate pinch in substance, done with a hex dumbbell instead of a plate for the same equipment-tagging reason `wrist-curl`'s entry already documents — confirmed by asking rather than assuming: the hunter has no kettlebell access, which the video's own version of this exercise needs. Added to `substitution.test.ts`'s bodyweight-only exception list — pinch strength genuinely needs a flat-sided load, same reasoning as the carry |
| Bodyweight gates — a second routine set, chosen by equipment access | **Done**, landed 2026-09-19 | A bodyweight-only hunter used to get the barbell six regardless — routines seeded unconditionally, before a profile (and equipment access) existed. Five phases, detailed in `implementation-plan.md` §4: (0) fixed a live equipment-normalization bug found on the way in — `bodyweight` was a plain selectable, so a full gym without it ticked reached only 41 of 64 exercises; `domain/equipment.ts`'s `effectiveEquipment()`/`isBodyweightProgramme()`/`applyEquipmentSelection()` now own this everywhere. (1) 17 new exercises, 11 fallback→prescribed promotions, across ten progression ladders. (2) `SEED_ROUTINES_BODYWEIGHT`, six `bw-` gates, every exercise performable with `['bodyweight', 'pullup_bar']`, volume-checked against `LANDMARKS` (every reachable muscle clears MEV). (3) routine seeding moved to `reconcileRoutines()` — wholesale replace, only when every existing row is provably untouched and no session is open, remapping cleared-gate history so switching equipment never triggers a Dungeon Break. (4) two new equipment-keyed advisories, `no-pullup-bar` and `no-external-load`. (5) verified end to end in a real browser (Playwright, zero console errors): Awakening → six correct gates → gate started, logged and cleared with a level-up → Analysis panel showing exactly the advisories each equipment scenario predicts |
| The CST split replaced with Push/Pull/Legs | **Done**, landed 2026-09-26 | Found on a real hunter's Analysis screen: the CST/back-biceps/legs split simultaneously fired `biceps-consecutive-days`, `many-variants-biceps:3` and `front-delt-overload` — three warnings the split's own shape guaranteed and no amount of set-shuffling inside it could fix. Designed a PPL x2 split (`SEED_ROUTINES`, `ppl-`-prefixed ids, same `dayOfWeek` values) from the existing prescribed library only — no new exercises — and verified it against the real `detectAdvisories`/`weeklyVolumeReport` before shipping: zero advisories fire, every muscle the split trains clears its MEV floor (traps stays below floor, same pre-existing gap the CST split had; grip runs a little hot but stays under its recoverable ceiling). The CST split's exact content is preserved as `LEGACY_SEED_ROUTINES_CST`, referenced only by `reconcileRoutines`'s untouched-row proof, so an already-onboarded barbell hunter's stored CST rows are still recognized as safe to replace — that migration path is what actually gets the new split onto an existing device. Verified end to end in a real browser: a fresh barbell Awakening shows all six PPL gates, no CST gate anywhere |
| Rear delts doubled on both Pull days, and routine corrections now reach already-seeded devices | **Done**, landed 2026-09-28 | Found on a hunter's own Analysis screen right after the PPL migration: "Front delts outweigh rear delts" and "Heavy front-delt volume". Those two warnings were the old CST sessions still inside the rolling 7-day window (the CST week plans 23.5 front-delt sets against 5 rear), not the new plan — but the PPL plan was thin too, at 11.5 front against 8 rear with only 6 direct rear-delt sets. Added **Dumbbell Rear Delt Fly** (prescribed, dumbbell, 12–20 reps, guide written) and put it alongside the existing Machine Reverse Fly (the reverse pec deck; gained the alias) on both Pull days, replacing Pull B's Prone Y-T-W Raise, a bodyweight raise that stays in the library and the bodyweight week. Rear delts go from 8 to 14 weighted sets a week (past their 12-set growth floor, ahead of front delts at 11.5), Pull A becomes 24 sets. The delivery path mattered as much as the exercises: `reconcileRoutines` returned early whenever the id set matched, so a content change under a live `ppl-` id would never have reached this hunter's phone — the same class of bug as the CST migration. It now refreshes a row whose id is live but whose content differs, justified by the same fact (no routine-edit path exists), and the old test that pinned "a renamed row is preserved" was replaced. Verified in a real browser: an account seeded with the previous Pull days and reloaded on the new build picked up both Pull days, and a second reload rewrote nothing |
| A real hunter's account never migrated off CST at all | **Fixed**, same day | The migration above shipped and worked for a fresh Awakening, but this hunter's own account stayed on CST. Root cause: their `monday-cst` row had 21 sets / 7 blocks, one short of `LEGACY_SEED_ROUTINES_CST`'s 23 sets / 8 blocks — their device was seeded before Cable External Rotation was added to the CST week, months earlier, and add-only routine seeding never patched the correction in. `reconcileRoutines`'s untouched-row proof required byte-identical content against the captured legacy shape, so it silently refused to touch a row that had never gone through the exact history the snapshot assumed. Fixed by dropping the content comparison entirely: `db.routines` has exactly two write paths in the whole codebase (`reconcileRoutines` itself and `wipeEverything`; confirmed by grep, sync never touches routines), so any row's id being one this codebase has ever shipped under is already sufficient proof it is seed-derived — content is allowed to have drifted from a correction that shipped after that device was seeded. `routineEquals`/`blockItemEquals` removed; `repo.test.ts` adds a regression test seeding a `monday-cst` row with the Cable External Rotation block stripped off, asserting it still migrates to PPL |
| A training calendar that only ever counts | **Done**, landed 2026-10-25 | The streak counts daily quests and resets when one is missed, so it could not answer "how long have I actually been training". New Calendar window on the Status screen (summon row, `?window=calendar`): a month grid, Monday first, with every day a gate was cleared marked, previous/next month bounded between the first cleared gate and the current month, and totals that never go down — days trained, weeks trained (Monday-anchored), months trained, and time since the first gate as months, weeks and days with the first day counted. "Cleared" is the test the rest of the app already uses, read from `projection.sessionSummaries`: a finished session with a gate rank, so an open gate, an abandoned one, or one with only warmups never counts (standards rule 15), while an Instant Dungeon or Red Gate does. A day with two gates counts once. Follows the programme: days with no routine (Sunday) are dimmed as rest days, never shown as missed, and a gate cleared on one still counts; a scheduled day that was not cleared is shown plainly, not in red, and days before the first gate carry no state. All of it is pure in `domain/trainingCalendar.ts`; the store builds `trainingLog` once in `recompute()` and the component only lays one month out. Verified in a real browser at phone width against twelve weeks of seeded history with gaps, a Sunday session, a double-gate day and an unfinished session, with the expected totals computed independently in plain JS. Costs about 2.0 KB gzipped. One limit worth knowing: it can only count gates logged in this app, so training from before the first logged gate is not in it |
| Legs Gate A without the squat or Romanian deadlift, and a Glute Step Down | **Done**, landed 2026-10-25 | At the hunter's own decision, Barbell Squats and Romanian Deadlift are out of Legs Gate A for now. Both stay in the exercise library untouched, and the seed carries a comment saying where to put the two blocks back. The squat's slot is now **Glute Step Down** (new prescribed exercise: pattern `lunge`, glutes primary, quads and hamstrings secondary, dumbbell and bench, 4 x 8-12, starts at bodyweight and loads like the Bulgarian split squat, with a how-to guide). Bret Contreras calls this movement the Glute-Dominated Step Down; that is kept as an alias, and the in-app name is the shorter "Glute Step Down" because a long title overflowed the guide dialog. That attribution comes from one secondary source and "invented by" is not verified, so the app says nothing about who created it, and the form cues are the standard glute-bias cues (forward lean, hips back, knee over the foot, heel tap, pause, no push from the free foot) rather than his own wording. The Romanian deadlift's slot is now Leg Extension, 3 x 12-15. Run through the real advisory and volume functions: still zero advisories (the hip thrust is classed as a hinge, so "no hip hinge" stays quiet); quads 15 and glutes 12 (7 direct sets, up from 3) are in range. Hamstrings would have dropped from 12.5 to 7.5, over the growth floor of 4 but under the productive range of 10 to 16, so Legs B's curl went from 3 to 4 sets, giving 10.5. Lower back goes to zero, because both removed lifts were what trained it. The Hamstring Curl's on-screen cue claimed the Romanian deadlift covered the hip-extension half and was rewritten. Two existing tests assumed the old Legs A; one of them (the Instant Dungeon day-of-week fallback) would have kept passing while no longer testing anything, since the squat is in no routine, so it now reads an exercise from today's own routine. Reaches an already-seeded phone only because of the routine-refresh fix above; verified in a real browser against an account seeded with the old Legs days. Found on the way, not fixed here: the exercise guide dialog overflows a 420px phone for any exercise name of roughly 22 characters or more (Tricep Overhead Extension, Cable Chest Press, Cable External Rotation and Machine Shoulder Press already do); cause and a one-line fix are written up as a separate task |
| A Measurements window with the last logged body readings | **Done**, landed 2026-11-13 | Nothing in the app showed the figures taken at the Awakening Test; the latest reading was only used internally. New Measurements window on the Status screen (summon row, `?window=measurements`, the row states the latest weight): weight, waist, neck, hip and body fat, each with the day it was logged and how long ago, what changed since the reading before, and the body-fat source (the existing `BODY_FAT_SOURCES` labels); plus height, from the profile. Each measurement is read on its own rather than from the newest entry, because the Reawakening Test lets waist, neck and hip be skipped, so the last neck reading can be from an earlier test than the last weight and keeps its own date. A measurement never logged says "Not logged" rather than disappearing. Pure `domain/measurements.ts` (`latestMeasurements`); kilograms and centimetres are stored and converted only in the panel (rule 10), checked in imperial too. **Chest is not shown because it was never recorded**: the Awakening and Reawakening tests only ask for weight, waist, neck, hip and body fat, so adding chest (or arms, thighs) means a new optional field in the body-metric schema and both tests. Verified in a real browser at phone width against a seeded Awakening plus a later re-measure that skipped neck, hip and body fat. Costs about 1.5 KB gzipped |
| Scan a QR, open the link, and the account is there | **Done**, landed 2026-12-22 | A hunter with a new phone scanned the pairing QR with the camera app and got "no usable data": it held plain text only this app's own scanner understood, and even then only the log moved, so a new phone needed its own Awakening Test and lost gold, shadows, titles and streak. The QR is now a link holding a one-time code (never the permanent key), and opening it on a new phone brings the whole account and goes straight to the Status Window. On a phone that already has a hunter it asks first. How it works: `infrastructure.md` §6. Fixed on the way: a sync run sent only the first 500 queued rows and then said "Up to date"; a gate mirrored while in progress stayed open on other devices forever (each device re-sends its log once to correct those already affected); pulled rows did not show until a reload; and turning sync on did not start one. `worker/transfer.test.ts` runs the real client against the real Worker on SQLite built from the real migrations. Known limit: the Hunter License Key can be written down but there is still nowhere to type it in, so losing the only phone loses the account |

### Open items that are not features

| Item | Severity | Detail |
|---|---|---|
| Phone checklist | User, ~10 minutes | Install to Home Screen, run Lighthouse, log a session in airplane mode |

### Health

| | |
|---|---|
| Tests | 1387 passing |
| Typecheck, `check:render`, build | Clean |
| Bundle | 203.21 KB JS + 20.47 KB shared `types` chunk (split out when the bridge became a second entry) + 7.50 KB CSS + 2.20 KB `workbox-window` ≈ 233.4 KB gzipped initial route, under half the ~480 KB Slow-4G budget. The Hunter License card, the QR scanner, and `ExerciseHelpModal` (the anatomy atlas SVGs live here — 111.84 KB gzipped, paid only the first time a hunter opens a "?") ship as their own lazy chunks — Tower, Shadow Army and Shop were folded back into the main bundle 2026-09-10 (each under 1 KB, not worth Suspense's timing cost) |
| Deployed | Live on workers.dev, deployed 2026-09-09 by the Actions workflow's first run — the router scroll-to-top fix and the workflow itself |

Every milestone through M11 is now **Done** or deliberately **Parked** — M4 closed 2026-09-09 once
the user added `CLOUDFLARE_API_TOKEN` as a repository secret and the Actions workflow's first push
to `main` deployed cleanly; M8 stays parked until the user decides to revisit it. Deploys are no
longer manual: a push to `main` now ships on its own, gated on the full suite and a post-deploy
smoke check.

## M11 — The Hunter License, as the Association issues it, landed 2026-09-09

All six commits of `docs/m11-plan.md` (now `git rm`'d — detail recoverable at the commit removing it,
summary in `docs/implementation-plan.md` §4). Driven by a supplied frame of the anime's own License
held against the app's dark card: the card is a printed Association document now, not a System panel
wearing the word "licence" — near-white, serif, rounded (the one deliberate exception to the app's
square-corner rule, recorded in `system-visuals-plan.md` §2). `domain/license.ts` extracted every
field decision as one pure, tested `licenseFields()` call, with `licenseAriaLabel()` built from its
output so the drawn card and its screen-reader text can't drift apart. The Category grid — class in
slot 0 (`NO CLASS` before a Job Change, never a blank dash), titles newest-first in slots 1-8, `-- --`
for an empty one, a `+N MORE` fold past seven — is the redesign's centrepiece, the empty-slots-tell-a-
story idea the reference itself is built on. Also fixed: the share PNG now renders from a fixed-3x
offscreen canvas regardless of display DPR, `document.fonts.ready` is awaited before first paint, and
the redraw effect depends on individual stat values and a joined title-id string rather than the
`total` object and `earnedTitleIds` array — both rebuilt fresh by `recompute()` on every unrelated
projection change, which was redrawing the card for it. A rename control under the card writes
through a new `renameHunter` store action.

## M10 — The Status Window, made faithful and readable, landed 2026-09-09

All ten commits of `docs/m10-plan.md` (now `git rm`'d — detail recoverable at the commit below,
summary in `docs/implementation-plan.md` §4). 753 tests passing, typecheck and `check:render` clean.
The first milestone driven by using the app rather than building it: the Status page read as sixteen
equally-weighted panels in one nine-screen scroll, against a supplied screenshot of the anime Status
window plus researched source material.

- [x] **Commit 0** Two gym bugs: `keepScreenAwake` wired to `createWakeLock()`, the rest timer dock
      lifted into `root.tsx` so it survives a route change (`1ff1406`)
- [x] **Commit 1** The type, the icons, the meter and the value pair — near-white bold type,
      `SystemIcon` at `strokeWidth={2.5}`, `SystemValue`'s large-figure-over-dim-max pair, `SystemMeter`
      rebuilt in four layers after the single-alpha fill was found to collapse at small heights
      (`2759358`)
- [x] **Commit 2** The mega-window split into an inline head, six archive panels moved off the page
      (`54d8be9`)
- [x] **Commit 3** The summon list and the `SystemOverlay` window, which window is open living in the
      URL search param rather than `Settings` so the hardware back button closes it for free
      (`ad4ee6e`)
- [x] **Commit 4** The Daily Quest deadline ring, the penalty stake quoted from the System's own
      voice, the reward block, and GOAL/CLEARED task groups. `domain/time.ts` gained
      `dayFractionRemainingPct`/`deadlineRingTone`, both clock-injected (`aedce31`)
- [x] **Commit 5** Weekly volume split into Trained/Untrained, warnings collapsed to title-only rows
      with severity as a left edge rule (`7223850`)
- [x] **Commit 6** The house button vocabulary, Daily Quest progress by stepper instead of a
      keyboard-summoning input, every gym-relevant target at 44px, Revoke Allocation moved into the
      Status footer as the one new confirmation this milestone adds, the Hunter License canvas moved
      behind a footer button so its chunk is never fetched on a normal visit (`3dc0d34`)
- [x] **Commit 7** A blueprint ground-texture layer, a staggered per-window entrance, and the copy
      pass — landed across Gate, Link and Awaken at the same time as Status, not as a Status-only
      treatment (`6f25061`)
- [x] **Commit 8** Each stat row explains what it is derived from, cited to `domain/stats.ts` rather
      than restated (`5c8d260`)
- [x] **Commit 9** The window title as a bordered box straddling the top border, `SystemPanel`'s
      `boxed` variant, and the frame levelling up with the hunter — `domain/frameTier.ts`'s
      `frameTierFor(rank, hunterClass)` threaded through every `SystemWindow` via a `FrameTierContext`
      set once in `root.tsx`

**Known gap:** commit 9's real-device scroll-framerate check (`[ANALYSIS]` summoned, the ground
layer in, the frame at its brightest) needs a phone — nothing reasoning from this machine can settle
it. If it drops frames, the plan's fallback is to drop the corner brackets and keep the near-white
hairline.

Bundle after M10: 202.85 KB JS + 6.55 KB CSS + 2.20 KB `workbox-window` ≈ 211.6 KB gzipped initial
route — still under half the ~480 KB Slow-4G install budget M4 commit 3 derived.

## M7 — The rest of the fantasy layer, landed 2026-09-08

All seven commits of `docs/m7-plan.md` (now `git rm`'d — detail recoverable at the commit below,
summary in `docs/implementation-plan.md` §4). 630 tests passing, typecheck and `check:render` clean.
Split from the original fourteen-item M7 in `implementation-plan.md` because eleven were surfaces
over a tested engine and three — Shop, Job Change Quest, Reawakening Test — need designing from
scratch; those three are **M7b**, not yet planned.

- [x] **Commit 1** The gate week view: seven days, each with routine, rank and cleared state, Dungeon
      Break marked (`4459ab6`)
- [x] **Commit 2** Red Gate and Instant Dungeon Key made fully playable — needed real store actions
      (`startInstantDungeon`, `enterRedGate`, `resolveRedGate`), not just presentation as first
      assumed. Found and fixed a structural bug along the way: `projection.ts` computed `gateRank:
      null` for any session without a matching `Routine`, silently blocking the gate-clear XP bonus
      and progress bonus for both new gate kinds, since both use `routineId: null` (`b893d7a`)
- [x] **Commit 3** Titles, runes and gold panels on the Status Window — gold shown with an honest
      line about the Shop not existing yet (`9acb97b`)
- [x] **Commit 4** The Demon Castle tower and Monarchs, read from `projection.nextTowerFloor` and
      `towerFloorCleared` (`d49d194`)
- [x] **Commit 5** The shadow army roster: the INT-derived cap made legible, and benching an active
      shadow promotes a dormant one by `resolveRoster`'s existing ordering — the hunter chooses who
      stays rather than the System picking for them (`43f44e9`)
- [x] **Commit 6** The Hunter License PNG card — the app's first canvas rendering, drawn at the real
      device pixel ratio, shared via the existing `shareImage` adapter with a download fallback.
      Shows `identity.hunterId`, never the license key (`c2d1530`)
- [x] **Commit 7** Route-level code splitting: the tower, roster and license card panels load via
      `React.lazy`, since none of them sits on the path to logging a set (`ff45ef2`)

**Also landed the same week, found on a real device, not part of the seven:** a gate already
cleared today kept re-offering Start Gate on return to `/gate` (`39a9626`); reloading a non-root
route after installing the PWA 404'd instead of serving the app shell (`8f35261`).

Bundle after M7: 196.16 KB JS + 5.97 KB CSS + 2.20 KB `workbox-window` ≈ 204.33 KB gzipped initial
route — still under half the ~480 KB Slow-4G install budget M4 commit 3 derived.

## M9 — Flavour, landed 2026-09-08

All four commits of `docs/m9-plan.md` (now `git rm`'d — detail recoverable at the commit below,
summary in `docs/implementation-plan.md` §4). 686 tests passing, typecheck and `check:render` clean.

- [x] **Commit 1** `domain/flavour.ts`: `flavourFor(table, key, seed, fallback)`, pure and
      deterministic per seed, falling back to the caller's current line on a missing key or an
      empty table. `ARISE.` deliberately excluded from the key set (`984d74b`)
- [x] **Commit 2** `scripts/generate-flavour.mjs`, run by hand like `generate-standards.mjs` and
      `generate-icons.mjs` already are — not a build step, so a bad line can never ship unread.
      Output is gitignored; 37 candidates generated across the 8 keys (`5161f1d`)
- [x] **Commit 3** Every call site rewired through `flavourFor` — reviewable as a pure refactor,
      since the table started empty and the full suite passed with no assertions touched (`12da4a0`)
- [x] **Commit 4** The table filled, curated from the 37 candidates down to 3-4 per key, each pool
      keeping the exact line already shipped. Caught and fixed one real mismatch along the way: a
      curated `daily_quest_arrived` line read "The Daily Quest has arrived" against a fallback of
      "Daily Quest has arrived" (no "The") — surfaced two Red Gate store tests that had been
      asserting an exact title substring, now checking tone and the unflavoured body instead
      (`55d4a32`)

Bundle after M9: 198.49 KB JS + 5.99 KB CSS + 2.20 KB `workbox-window` ≈ 206.68 KB gzipped initial
route — still under half the ~480 KB Slow-4G install budget M4 commit 3 derived.

## M7b — The System Shop, the Job Change Quest, and the Reawakening Test, landed 2026-09-08

All seven commits of `docs/m7b-plan.md` (now `git rm`'d — detail recoverable at the commit below,
summary in `docs/implementation-plan.md` §4). 676 tests passing, typecheck and `check:render` clean.
The three items M7 was split away from because each needed an engine designed, not a surface built.

- [x] **Commit 1** `classFromStats`: Fighter/Tanker/Assassin/Ranger from whichever of STR/VIT/AGI/PER
      is highest, INT excluded (it already governs the shadow roster's mana capacity), with an
      explicit tie-break priority rather than an accidental one (`9b444ff`)
- [x] **Commit 2** `hunterClass` derived from a completed `job_change` `QuestLog` row rather than
      stored on `Progress`, so a correction re-grades it like every other derived figure. The Status
      Window's class line now explains "no class yet" instead of dead-ending on it (`3c6c190`)
- [x] **Commit 3** The Job Change Quest wired into `ensureQuestsForToday` and its surface — the
      "benchmark week" is framing, not an enforced timer, since nothing in the brief specifies what
      a partial week should do (`51dfdaf`)
- [x] **Commit 4** `QuestLog.supersedes` (same pattern as `SetLog.supersedes`) and the Daily Quest
      reroll — required fixing every dayKey+type quest lookup to resolve the active row rather than
      assume one row per day (`a115e04`)
- [x] **Commit 5** The Shop engine: a two-item catalogue (Rest Token, Quest Reroll) priced by
      calibration against real gold income, not invented — a closed-set test enforces "gold never
      buys what the log has to earn" (`bd8f2cf`)
- [x] **Commit 6** The Shop surface, replacing `GoldPanel` (deleted — its "no Shop yet" copy was no
      longer true). A Quest Reroll purchase checks something is open to reroll *before* charging
      gold (`0df488b`)
- [x] **Commit 7** The Reawakening Test — reframed from "recomputes rank" (rank already recomputes
      on every call) to "a prompt to re-measure": the input goes stale, not the arithmetic. Reuses
      the Awakening Test's own physique-step fields (`605a3f3`)

Bundle after M7b: 197.91 KB JS + 5.99 KB CSS + 2.20 KB `workbox-window` ≈ 206.10 KB gzipped initial
route — still under half the ~480 KB Slow-4G install budget M4 commit 3 derived.

## M6 — Sync and System Link, landed 2026-09-06

All six commits of `docs/m6-plan.md` (now `git rm`'d — detail recoverable at the commit below,
summary in `docs/implementation-plan.md` §4). 613 tests passing, typecheck and `check:render` clean.
Two of the six landed no production code at all — F1 and F6's predicted seams did not
materialize, so those commits are a live discovery run against the deployed Worker, written down.

- [x] **Commit 1** `syncNow`: fire-and-forget, coalesced, exponential backoff, a persisted daily
      request-count budget (`c5dd958`)
- [x] **Commit 2** The triggers — app foreground, after `finishGate`, manual — gated on
      `settings.syncEnabled`, never reachable from `logSet`/`correctSet` (`f6368b2`)
- [x] **Commit 3** (discovery) First live run of the real client against the deployed Worker with
      real Dexie rows: push, idempotent pull, a correction, dedupe, forget-me — all correct with no
      code change (`ffadb1e`)
- [x] **Commit 4** The Hunter License Key screen at `/link`: the loss warning first, the key, a
      bundled `qrcode` render, sync status, manual sync, Forget The Mirror behind a confirmation
      (`b26f135`)
- [x] **Commit 5** QR scanning: `BarcodeDetector` preferred, `jsqr` dynamically imported only when
      it is absent — confirmed in its own chunk, absent from the main bundle (`356833a`)
- [x] **Commit 6** (discovery) Two-device convergence: an explicit test for `dropSuperseded`'s
      arrival-order independence, plus a live run pulling one Dexie database's pushed rows into a
      second, separate one — identical projections both ways (`74e1d73`)

Bundle after M6: 206.87 KB JS + 5.87 KB CSS gzipped (`qrcode` is now actually used, unlike the
"present but dead" number M4 H2 measured). Still pending M4 commit 3's real, derived budget.

## M5 — The game layer, landed 2026-09-07

All eight commits of `docs/m5-plan.md` (now `git rm`'d — detail recoverable at the commit below,
summary in `docs/implementation-plan.md` §4). 595 tests passing, typecheck and `check:render` clean.

- [x] **Commit 1** (F1) `ensureSeeded` upserts exercises unconditionally (`bulkPut`), keeping
      routines add-only, so a shipped correction reaches a device seeded before it existed (`8f2cdfe`)
- [x] **Commit 2** (F3) Fatigue holds `insufficient_data` until the chronic window spans four real
      weeks of training, not just a non-zero denominator — a normal first week no longer reads as
      `danger` (`5338931`)
- [x] **Commit 3** (F4) `resolveRepRecords`, the rep-count equivalent of a boss kill for a bodyweight
      movement `resolveBosses` can never credit (`6f5ea7b`)
- [x] **Commit 4** (F2) Daily Quest per-item progress: `completeDailyQuest`'s `progressByKind`
      parameter, declared but ignored, now merges into the stored payload and completes once every
      item is met (`c35ed90`)
- [x] **Commit 5** The Daily Quest panel (`af73ad2`)
- [x] **Commit 6** Streak panel with the forgiveness controls (`a24ea25`)
- [x] **Commit 7** Allocation, fatigue ring, volume bars, deload prompt, advisories (`f7c6592`)
- [x] **Commit 8** Level-up window, caught centrally in `recompute()` regardless of which action
      changed the level (`68593c7`)

**Also landed same day, not part of the eight:** the rest-timer countdown ring (`SegmentedRing`
repurposed — fills as time runs out, warns under 10s remaining), and two design-system bugs found
on a real device screenshot — `SystemWindow`'s `sharp` corners made the one-true-look instead of an
opt-in, and `StatRow`'s meter (a flex row nested as a plain flex item) stopped a third of the way
across the card.

**Bundle, measured:** 205.33 KB JS + 5.86 KB CSS gzipped — still pending M4 H1/H2's real budget.

## Exercise substitution, landed 2026-09-06

All eight commits of the substitution plan (git history, deleted; see `3edda1e`-style note below)
are in — not a milestone from `implementation-plan.md`, but a full feature written and shipped the
same day it was found needed, from a real Saturday Cardio and Abs Gate where two stations in a row
were occupied.

- [x] **C1** `bodyweightFactor` per exercise, replacing "full bodyweight for any `usesBodyweight`
      movement" (a sit-up does not move 72 kg — commit `5ce8d44`). Re-grades history, since the
      projection is derived, never stored (rule 4); announced once via a System window comparing the
      level before and after.
- [x] **C2** XP for time/distance work at 20 XP/minute — `isHardSet` rejected `reps <= 0` outright,
      so a treadmill interval earned zero XP and zero gate credit (`27c12f0`).
- [x] **C3** One progression ladder per movement pattern, fixing Incline/Pike/Diamond Pushups
      disagreeing with Pushups' own ladder (`66d39f5`).
- [x] **C4** `role: 'prescribed' | 'fallback'` on `ExerciseSchema`, plus 16 seeded fallbacks for the
      equipment deserts the audit found (`5d33216`).
- [x] **C5** `substitutesFor`, the pure ranking function: excludes anything needing blocked
      equipment, tiers the rest by pattern/muscle match, ranks by ladder adjacency and rep-range
      overlap, demotes anything already in today's routine (`d07154c`).
- [x] **C6** `SetLog.substitutedFor`/`substitutionReason`, and the `substituteExercise` store action
      (`9de7140`).
- [x] **C7** The Swap control on every block in `ActiveGateScreen` (`6b2b0eb`).
- [x] **C8** The substitution count in the finish-gate summary (`4d6f484`).

**Known gap, not yet fixed:** `repo.ensureSeeded()` only `bulkAdd`s exercises missing by id — it
never updates a row already in Dexie. A real device seeded before C1/C4 will not pick up the
corrected `bodyweightFactor` values or the new fallback exercises until exercise seeding upserts
unconditionally (safe, unlike routines, since exercises are never hand-edited).

**Also known:** the initial-route bundle is 200.76 KB JS + 5.52 KB CSS gzipped, over the 200 KB
target `infrastructure.md` set at M2 (which was already "at the line" before this feature). Nothing
failed the build — there is no automated gate on this number — but it is drifting and worth a
code-splitting pass before it drifts further.

## Two bugs found on a real device, fixed 2026-09-06

Both from a phone screenshot of the deployed Status Window, right after the visuals pass below.

- [x] **Two design systems, not one.** `sharp` was a `SystemWindow` variant only the Status Window
      opted into — every other window (Gate, Awakening, Double Dungeon, the rest-timer bar) stayed
      `rounded-lg`. Nobody was ever going to opt out, so the variant is gone: `SystemWindow` is
      always square-cornered now, faint glow by default and `shadow-system-strong` reserved for
      `strong`. The rest-timer sticky bar's `rounded-t-lg` matched it
- [x] **`StatRow`'s meter stopped a third of the way across the card, empty space after it.**
      `StatBar`'s root is itself a flex row; nested as a plain flex *item* inside `StatRow`'s row
      (no `flex-1`), it shrank to its own content's width — and its meter div has no in-flow
      children (the fill bars are absolutely positioned), so that content measured ~0. Not
      conditional content, just a missing `min-w-0 flex-1` wrapper around `<StatBar>`

## System visuals, in progress 2026-09-06

Working through `docs/system-visuals-plan.md` in sequence. Landed so far (steps 1-5, 7):

- [x] `--color-ink-faint` raised from `#5b7093` (~3.6:1 on `--color-panel`) to `#7b90b3` (~5.2:1)
- [x] Notification queue split into two tiers on `SystemMessage.kind`: `toast` (stacks, capped at
      three, auto-dismisses after 6s) and `window` (opaque, scrimmed, one at a time, dismissed
      deliberately — Escape and focus-return handled). Gate cleared, boss slain, ARISE and title
      acquired are `window`; everything else defaults to `toast`. Fixes the two bugs the plan
      called out: `bg-panel/95` letting content bleed through, and `finishGate` stacking five
      windows over each other
- [x] `SystemMeter` (outline plus lit core), with `ManaBar` and `StatBar` rewritten over it —
      same names, same props, no caller changed
- [x] `lucide-react` (1.37.0) plus `SystemIcon`, the restyling wrapper (`strokeWidth={1.5}`,
      never overridden per call). `StatRow` wraps `SystemIcon` + `StatBar` rather than adding an
      icon prop to `StatBar` itself, so `StatBar`'s prop contract stays untouched
- [x] `sharp` variant on `SystemWindow` (`rounded-none` + `--shadow-system-faint`), used on the
      Status Window
- [x] `.system-frame` (broken-frame CSS) and the ground-texture scratches over the body vignette

**Bundle delta, measured, not assumed:** `pnpm run build` now reports 203.37 KB JS gzip (was
200.76 KB per the M4 note above) and 5.82 KB CSS gzip. That is six tree-shaken icons plus the new
components, somewhat over the plan's "3-5 KB" estimate — worth attributing precisely once M4's
H1/H2 (bundle sourcemap attribution, still open) lands a real budget rather than the invented
200 KB line.

**Not done yet:**
- [x] `SegmentedRing` (the plan's segmented-fatigue-ring construction, generalised) — landed with
      its first real caller: the rest timer in `gate.tsx` now shows a 12-arc ring that fills as
      the rest elapses, shifting to `warn` under 10s remaining, with the `m:ss` digits centred
      inside. `useRestTimer`/`rest-timer.ts` gained `totalSec`/`elapsedPct` to drive it
- [x] The fatigue reading got its Status Window caller in M5 commit 7 (`FatiguePanel`, driven by
      `projection.fatigue.gauge`) — see the M5 entry above
- [ ] The rank badge restyle and gate diamond remain unbuilt — nothing calls them yet
- [ ] Step 8's phone verification (60fps with all glow enabled, `prefers-reduced-motion` /
      glow-reduction check) — needs a real device, not something reasoning from this machine can
      settle

## Bugs found on a real device after M3, fixed 2026-09-06

Both reproduced by clicking Start Gate on `/gate`.

- [x] **`/gate` crashed with React #185** the instant a session opened. `targetFor` called
      `computeNextTarget` fresh on every read, and a Zustand v5 selector that calls a store method
      returns a new object every render — `useSyncExternalStore`'s `Object.is` check never settles,
      so the component re-renders forever. Fixed by computing every exercise's target once in
      `recompute()` (`targetsByExerciseId`), so `targetFor` and the map itself are stable references
      until the next real state change. Also added `abandonGate` (deletes an open session and its
      sets outright) since a session stuck open behind the old crash had no other way out.
      Written up as engineering-standards rule 13, with `scripts/check-render-rules.mjs` enforcing
      the mechanical half of it in `pnpm run build`.
- [x] **Opening a gate paid a full E-rank gate-clear bonus (200 XP) before any set was logged.** Two
      defects combined: `gateDifficulty([])` scored 0 but still returned the initialiser rank `'E'`
      (an empty plan is not an E-rank session — it is no session), and `projectPlayer` walked every
      session with no `endedAt` filter, so an open session banked XP, tonnage, PRs and a gate rank
      immediately rather than waiting for Finish Gate. Fixing only one hid the other. Written up as
      engineering-standards rule 15.

Regression tests: `src/domain/gates.test.ts` (empty plan → null rank), `src/domain/projection.test.ts`
("an open session pays nothing until it is finished"), `src/app/state.test.ts` (the same through the
real store actions, plus a `targetFor` reference-stability test).

Rule 14's route mount tests now exist: `src/app/routes/routes.dom.test.tsx`, four routes under
happy-dom. They assert TanStack Router's `CatchBoundary` is absent rather than that nothing threw,
because the router catches a render crash and swaps in its own "Something went wrong!" screen — a
test looking for a throw passes green while the app is dead. Verified against a deliberately
unstable selector: only the live-session case goes red, which is the production symptom exactly.

## Where the build stands (M3 landed 2026-09-04)

All seven commits of the M3 plan (git history, `3edda1e`) are in. The engine, store, and rest-timer corrections
(G1-G6) landed first, needing no screen to exist; then the gate screen itself — live blocks and
supersets in the routine's own order, each with its target and reason from the progression engine,
thumb-sized set entry per the exercise's unit, in-place correction, and the rest timer wired to the
Screen Wake Lock and a chime. M3-D5's full Friday Legs integration test passes: 17 sets logged,
finished, and every exercise's next target reads `increase_load` at the right increment.

One deliberate scope cut from the plan: no separate session-summary *screen*. `finishGate` already
queues everything a summary would show — tonnage, hard sets, XP, gate rank, PRs, shadows, titles —
through `pushMessage`, and `MessageQueue` renders it. Building a second screen for the same numbers
would have been an abstraction the milestone didn't need; revisit only if the message-queue
presentation turns out not to read as a summary on a real phone.

## Where the build stood (M2 landed 2026-09-04)

Done: the whole domain engine, the data model, the storage layer, the platform adapters, the
identity and sync client, the Worker with D1 and the cron trigger, the service worker, and now the
app shell: entry point, router, the System component vocabulary, identity persistence, the
Awakening Test, the Double Dungeon, and the minimal Status Window. `pnpm run build` succeeds.
448 tests pass and every TypeScript project typechecks clean.

Not started: session logging, the rest timer, targets, and everything past the E-Rank window. The
engine behind those screens is finished and tested, so what remains is presentation work on top of
a working core.

The sequenced plan lives in `docs/implementation-plan.md`, and the verified Cloudflare limits and
resource budget live in `infrastructure.md`. Read both before starting. Milestone M4 in the plan
is the point at which this becomes usable on a phone in the gym.

## Corrections landed (found by running the Worker; see docs/implementation-plan.md)
- [x] C1 Move `migrations_dir` inside the d1_databases entry; wrangler warns it is unexpected
- [x] C2 Set `compatibility_date` to 2026-09-02, since today's date is newer than the runtime runs
- [x] C3 Reduce the multi-row insert to 16 rows; 20 rows is exactly D1's 100-parameter limit
- [x] C4 Sync payloads cross as opaque strings so the Worker does no JSON work; cap rows at 200
- [x] C5 Rename the sync response `applied` field to `received`; it reports offered, not inserted
- [x] C6 Contentless push, and cap subscriptions per cron run at 8 (subrequest and CPU limits)
- [x] C7 Stop re-reading the whole database after every logged set; append in memory instead
- [x] C8 Use the Zod 4 idiom `z.url()` rather than `z.string().url()`
- [x] C9 One daily cron instead of `*/15` polling; drop `isDue`, `notify_minute`, `tz_offset_min`
- [x] C10 Delete the photo and Cloudinary remnants: the Dexie `photos` table and `LocalPhoto`, the
      four repo photo functions, the three photo settings fields, and the Cloudinary hosts in
      `public/_headers`
- [x] C11 Sync client resends the same batch on every pull round; send once, then pull with an
      empty change set. Also fixes the double-counted `pushed` total
- [x] Extract the bounds into `worker/limits.ts` and add the guard test asserting they sit under the
      documented Cloudflare limits

Step-by-step plans for M1, M2 and M3 were deleted once each milestone landed. They are in git
history at `3edda1e` (`docs/m1-plan.md`, `m2-plan.md`, `m3-plan.md`). Only the current
milestone's plan is kept on disk; see `docs/m4-plan.md`.

## Phase 0 — Awakening, logging, PWA
- [x] Scaffold Vite + React + TS + Tailwind, pnpm, strict tsconfig
- [x] Domain types + Zod schemas (single source of truth)
- [x] Unit conversion layer (store kg/cm, convert at render only)
- [x] Day-rollover clock at 04:00 local
- [x] Dexie schema + repositories
- [x] Exercise library seeded from the real training week, with aliases
- [x] Seed the 6 routines including Thursday and Friday supersets
- [x] Awakening Test onboarding (sex, bodyweight, height, age, training years, units, equipment)
- [x] Optional skippable tape step at end of onboarding (waist, neck, hip; body-fat % deferred to
      the M5 Physique panel, along with a live Navy-formula estimate)
- [x] F1 **Persist the Hunter Secret.** `createIdentity()` was never called and the secret was
      stored nowhere, so an identity would not survive a reload and System Link could never pair.
      New Dexie `identity` store, minted on first launch, kept by `clearAll()` unless explicitly
      forgotten
- [x] F4 `parseHeightToCm` for imperial height entry; `parseWeightToKg` had no length equivalent
- [x] F5 The Double Dungeon branches on `useReducedMotion()`, not CSS — the global reduced-motion
      rule in `index.css` would make a keyframe-driven sequence flash instead of degrade
- [x] F6 (deferred, correctly) Vitest collects `*.test.ts` only, so a component test would need to
      stay non-JSX or the include pattern would need to change. Sidestepped rather than fixed: the
      onboarding step machine is pure and tested instead, and the components that read it are thin
      and untested by design. Still open for the rest timer in M3, the first real candidate for a
      DOM testing stack
- [x] Session logging UI (log sets, weight, reps, RPE, warmup flag)
- [x] Rest timer with Screen Wake Lock
- [x] G1 `targetFor` resolves the routine by today's day of week, not the active session's
      `routineId`. A session crossing the 04:00 rollover falls through to the default 3 planned
      sets, so Friday's 4-set squat is shown 3 rep targets with no sign the number is a fallback
- [x] G2 `BlockItem.repRange` is seeded deliberately and never read - the engine only ever uses
      `exercise.repRange`. Not wrong today (every seeded value matches) but two sources of truth for
      one fact, and editing a routine's rep range would silently do nothing. Engine takes an override
- [x] G3 Nothing supplies `startGate`'s optional `bodyweightKg`, and `projection.ts` feeds it into
      tonnage for every `usesBodyweight` exercise. Omitting it counts a bodyweight push-up as zero
      tonnage, understating XP silently. Default it inside the store, not at the call site
- [x] G4 `state.correctSet` cannot patch `isWarmup` though `repo.correctSet` can. It is the one
      correction that changes the future: warmups are filtered out of the progression input
- [x] G5 `logSet` computes `order` as `existing.length`, which counts superseded rows - a correction
      leaves a duplicate order and a gap. Low severity (`dropSuperseded` runs before any sort) but
      `max(order) + 1` over live rows is the honest computation
- [x] G6 The rest timer cannot use `setInterval`: hidden tabs throttle to ~once a minute and squat
      rest is 210s. Derive from an absolute `endsAt`, recompute on `visibilitychange`, and re-acquire
      the wake lock on becoming visible - `createWakeLock()` drops its sentinel when the page hides.
      `src/app/rest-timer.ts` holds the pure arithmetic; `src/app/useRestTimer.ts` wires it to the
      gate screen with the wake lock, the chime, and sessionStorage per M3-D3
- [x] PWA icons generated by script with no new dependency (scripts/generate-icons.mjs)
- [x] Read-only Today's Gate screen, so the programme is on the phone before logging exists
- [x] Rest days: no quest, no penalty, and the streak steps over them. Fixed a second bug where the
      longest streak could never exceed 6 on a six-day week
- [x] workers.dev subdomain, D1 database and its schema, all created through the Cloudflare API
- [ ] `wrangler login`, then the first deploy — the only step that needs a person
- [ ] PWA manifest verified on device, Workbox precache confirmed, install prompt (Android)
- [x] F2 (closed) `public/` held only `_headers`: the favicon, apple-touch-icon and all three manifest icons
      referenced by `index.html` and `vite.config.ts` do not exist yet (M4, unless the build refuses)
- [x] Double Dungeon first-launch sequence

## M4 — Installed, automated, and measured, landed 2026-09-09

- [x] PWA icons generated by script, no new dependency
- [x] Private GitHub repository, pushed
- [x] First real deploy, verified with curl
- [x] CPU measured from Workers GraphQL analytics: P50 780 us, P99 2994 us (cheap paths only)
- [x] H6 `pnpm run deploy` runs the typechecker but never vitest, so it can ship a red suite.
      Added a `verify` script and made `deploy` depend on it
- [x] H3 Measure the sync path: P50 3.08 ms, P99 10.82 ms over a window of real `/api/sync` traffic
- [x] H1/H2 Attributed the bundle with a throwaway sourcemap build via `pnpm dlx`; `motion` was the
      real second-largest thing (84 KB gzipped, one component's fade) and was cut entirely
- [x] Post-deploy smoke check: health, 401 on unauthenticated sync, JSON 404, SPA fallback on /gate
- [x] H4 GitHub Actions workflow. `.github/workflows/deploy.yml`, gated on `CLOUDFLARE_API_TOKEN` as
      a repo secret the user created (the Cloudflare MCP grant cannot mint one — 9109 on token
      creation). First push to `main` deployed clean end to end
- [ ] H5 The setup script is now disaster recovery rather than setup, and wants writing after the
      VAPID keys exist in M8. Demoted off the critical path
- [x] Record every measured number in infrastructure.md, replacing the "~1-2 ms" estimate

### On the phone, which nothing here can check — still open, needs a physical device
- [ ] Add to Home Screen, and confirm the icon is the chevron mark
- [ ] Launches standalone: no browser chrome, dark, portrait
- [ ] Airplane mode: start a gate, log sets, use the rest timer, finish
- [ ] Rest timer with the screen locked for a minute - remaining time correct, not frozen (M3 G6)
- [ ] Lighthouse PWA category against the live URL
- [ ] Sunday morning: confirm the Rest Day window

`docs/m4-plan.md` is retired per the plan lifecycle — detail recoverable at the commit removing it.

## Phase 1 — Game layer
- [x] XP formula and level curve, calibrated to about level 50 per year
- [x] Five stats: derived half (28-day rolling window)
- [x] Five stats: allocated half (3 points per level) biasing quest generation
- [x] Status Window home screen, grown into the full window: Daily Quest panel, streak and
      forgiveness controls, stat allocation, fatigue ring, volume bars, deload prompt, advisories
      (M5, landed 2026-09-07 — roster detail stays for M7's shadow/tower screens)
- [x] Daily Quest generation and completion, with per-item progress entered by hand (M5 commit 4)
- [x] Streak tracking, rest tokens, illness and travel declaration, streak freeze
- [x] Penalty Quest on missed daily (adds work, never deletes progress)

## Phase 2 — Progression engine (the deliverable)
- [x] e1RM (Epley) and PR detection
- [x] Double progression per exercise (rep range and increment table)
- [x] Bodyweight progression ladder (reps, tempo, load, variation)
- [x] Next-session target computation per exercise
- [x] Weekly hard-set volume per muscle against MEV, MAV, MRV landmarks
- [x] ACWR fatigue (7-day tonnage over 28-day tonnage divided by 4) and XP multiplier
- [x] Deload trigger (fifth week, ACWR above 1.5, or two sessions of e1RM regression)
- [x] Recovery Quest when ACWR is above 1.5
- [x] Program-gap advisories (no hinge, no grip, no unilateral, front-delt volume), dismissible

## Phase 3 — Sync
- [x] Hunter Secret generation and SHA-256 identity
- [x] D1 schema and migrations
- [x] Hono `/api/sync` with monotonic per-hunter seq
- [x] Per-hunter rate limiting in D1, not KV
- [x] Client sync loop, append-only event log only
- [x] Hunter License Key display and loss warning
- [x] System Link QR pairing (render and scan)

## Phase 4 — Gates and progression fantasy
- [x] Gate rank E to S from planned tonnage times intensity
- [x] Boss set is the top set, a PR is a boss kill
- [x] Dungeon Break at 7 days open, backlog penalty
- [x] Red Gate (voluntary, no partial credit)
- [x] Instant Dungeon Key (bodyweight-only from available equipment)
- [x] Hunter Rank from published strength standards, offline table
- [x] Reawakening Test every 8 to 12 weeks (M7b commit 7 — a prompt to re-measure, not a
      recalculation; see F4)
- [x] Shadow extraction, shadow ranks from e1RM percentile, INT-capped roster
- [x] Marshal shadows for strongest lifts
- [x] Titles and achievements
- [x] Gold and the System Shop (M7b commits 5-6 — Rest Token and Quest Reroll only; themes and
      cosmetics dropped pending a contrast audit, see m7b-plan F5)
- [x] Runes and Skills gated by level (drop sets at 10, rest-pause at 15, clusters at 25)
- [x] Job Change Quest around level 20 (M7b commits 1-3)
- [x] Demon Castle 100-floor tower
- [x] Monarchs — shipped as canon boss names on every tenth tower floor (M7 commit 4), not the
      richer "own past PRs, Monarch of Sloth" concept this line originally meant. That version was
      never built; if it is still wanted, it needs its own plan
- [x] Hunter License shareable PNG stat card

## Phase 5 — Push
- [ ] VAPID keypair via setup script, private key as a Worker secret
- [x] Push subscription endpoint and D1 storage
- [x] Cron Trigger daily quest push
- [x] Service worker push and notificationclick handling
- [x] Android install prompt from a user gesture (landed 2026-09-10, see below)
- [ ] Push notification permission request from a user gesture

## Photos — dropped (decided 2026-09-03)

Progress photos fed nothing in the engine: no XP, no rank, no stats, no progression. They carried
the only billing exposure in the stack, so they were cut and R2 was cut with them. Removing the
dead code is correction C10.

## Phase 6 — Flavour
- [x] Build-time generated System flavour text (M9, landed 2026-09-08 — see above; this checkbox
      was just never flipped)
- [ ] Optional Workers AI endpoint for free-text set parsing

## Infrastructure and ops
- [x] wrangler.jsonc with static assets, SPA fallback, D1 binding, cron
- [ ] One-time setup script (D1 create, VAPID, secrets)
- [x] GitHub Actions deploy on push to main
- [ ] GitHub secret scanning and push protection enabled before first push
- [x] Strict CSP headers via public/_headers, since asset serving bypasses the Worker
- [x] Vitest suite over the whole domain layer (414 tests passing)
- [ ] Verification pass by a fresh-context sub-agent against BUILD_PROMPT.md
