// @vitest-environment happy-dom
/**
 * Route mount tests — standards rule 14. One per route, in the state a user
 * actually reaches it in, asserting the screen renders rather than crashes.
 *
 * These assert on the absence of TanStack Router's CatchBoundary, not on a
 * thrown error, because the router catches a render crash and swaps in its own
 * "Something went wrong!" screen. A test that only checked for a throw would
 * pass green while the app showed the red error box in production, which is
 * exactly what happened with the React #185 crash on /gate.
 *
 * Deliberately no assertions about text, layout, or styling: rule 14.
 */
import 'fake-indexeddb/auto'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wipeEverything } from '../../db/repo'
import { dayOfWeekForKey } from '../../domain/time'
import { useApp } from '../state'
import { clearRestTimer, startRestTimer } from '../useRestTimer'
import { awakenRoute } from './awaken'
import { gateRoute } from './gate'
import { indexRoute } from './index'
import { linkRoute } from './link'
import { rootRoute } from './root'

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

// Built once: a route may only be attached to its parent a single time.
const routeTree = rootRoute.addChildren([indexRoute, awakenRoute, gateRoute, linkRoute])

/** Mounts the app at `path` and returns what it rendered. */
async function mountAt(path: string): Promise<string> {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  })

  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)

  await act(async () => {
    root.render(<RouterProvider router={router} />)
  })
  const html = container.innerHTML

  await act(async () => root.unmount())
  container.remove()
  return html
}

/** Fails on the router's error screen, and on a route that rendered nothing. */
function expectRendered(html: string): void {
  expect(html).not.toContain('Something went wrong')
  expect(html.length).toBeGreaterThan(0)
}

/** Like `mountAt`, but keeps the container mounted so a test can click into it. */
async function mountInteractive(path: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)

  await act(async () => {
    root.render(<RouterProvider router={router} />)
  })

  return {
    container,
    router,
    unmount: async () => {
      await act(async () => root.unmount())
      container.remove()
    },
  }
}

async function click(element: Element | null | undefined): Promise<void> {
  if (!element) throw new Error('nothing to click — the button this test expected is not in the tree')
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

async function awaken(): Promise<void> {
  await useApp.getState().completeAwakening({
    profile: {
      sex: 'male',
      birthYear: 1998,
      heightCm: 178,
      unitPref: 'metric',
      trainingYears: 2,
      equipmentAccess: ['barbell', 'dumbbell', 'machine'],
    },
    bodyweightKg: 72,
  })
}

beforeEach(async () => {
  await wipeEverything({ forgetIdentity: true })
  await useApp.getState().load()
})

describe('every route mounts', () => {
  it('/awaken renders for a hunter with no profile', async () => {
    expectRendered(await mountAt('/awaken'))
  })

  it('/ renders the status window once a profile exists', async () => {
    await awaken()
    expectRendered(await mountAt('/'))
  })

  it('/gate renders the preview with no session open', async () => {
    await awaken()
    expectRendered(await mountAt('/gate'))
  })

  /**
   * The regression test for the #185 crash. `ActiveGateScreen` only mounts once
   * a session is open, which is why every other route stayed green while /gate
   * was a blank screen in production.
   */
  it('/gate renders the live session with a gate open', async () => {
    await awaken()

    const routine = useApp.getState().routines[0]
    if (!routine) throw new Error('seed produced no routines')
    await useApp.getState().startGate(routine.id)
    expect(useApp.getState().activeSessionId).not.toBeNull()

    expectRendered(await mountAt('/gate'))
  })

  it('/link renders the License Key screen, sync off by default (m6-plan commit 4)', async () => {
    await awaken()
    expectRendered(await mountAt('/link'))
  })
})

describe('the glow rule: exactly one strong window per screen (m10-plan commit 2, F1)', () => {
  it('Status renders more than one SystemWindow heading, with [STATUS WINDOW] among them, and exactly one strong window', async () => {
    await awaken()

    const { container, unmount } = await mountInteractive('/')
    const headings = Array.from(container.querySelectorAll('h2')).map((h) => h.textContent)
    expect(headings.length).toBeGreaterThan(1)
    expect(headings).toContain('[Status Window]')
    expect(container.querySelectorAll('.shadow-system-strong').length).toBe(1)

    await unmount()
  })

  it('Gate carries exactly one strong window, with no session open', async () => {
    await awaken()

    const { container, unmount } = await mountInteractive('/gate')
    expect(container.querySelectorAll('.shadow-system-strong').length).toBe(1)

    await unmount()
  })

  it('Gate carries exactly one strong window, with a session open', async () => {
    await awaken()
    const routine = useApp.getState().routines[0]
    if (!routine) throw new Error('seed produced no routines')
    await useApp.getState().startGate(routine.id)

    const { container, unmount } = await mountInteractive('/gate')
    expect(container.querySelectorAll('.shadow-system-strong').length).toBe(1)

    await unmount()
  })
})

/**
 * The one-time system-intro notification (commit 3 item 7) also fires on a
 * fresh hunter's first `/` mount, and a `kind: 'window'` message pre-empts
 * the summon overlay by design (they never render together — tested below).
 * These tests are about the *summon* overlay specifically, so each marks the
 * intro already-seen before mounting, same as a hunter well past their first visit.
 */
async function awakenPastIntro(): Promise<void> {
  await awaken()
  // `messages` is in-memory only (never persisted, never cleared by
  // wipeEverything+load), so a stray notification from an earlier test in
  // this file would otherwise leak in as a false "dialog" already open.
  useApp.setState((s) => ({ settings: { ...s.settings, systemIntroSeen: true }, messages: [] }))
}

describe('the summon overlay (m10-plan commit 3, F14)', () => {
  afterEach(() => {
    useApp.setState({ messages: [] })
  })

  it('with no window param, renders the summon list and no overlay', async () => {
    await awakenPastIntro()

    const { container, unmount } = await mountInteractive('/')
    expect(container.textContent).toContain('[ Analysis ]')
    expect(container.querySelector('[role="dialog"]')).toBeNull()

    await unmount()
  })

  it('an unknown window value renders no overlay rather than throwing', async () => {
    await awakenPastIntro()

    // A raw URL, the way a stale link or a tampered address bar arrives —
    // `router.navigate({ search })` trusts a typed object and skips
    // `validateSearch` entirely, so only a URL-parsed search exercises the
    // normalisation this test is actually about.
    const { container, unmount } = await mountInteractive('/?window=bogus')
    expectRendered(container.innerHTML)
    expect(container.querySelector('[role="dialog"]')).toBeNull()

    await unmount()
  })

  it('opens on tapping a summon row, and closes on navigating back', async () => {
    await awakenPastIntro()

    const { container, router, unmount } = await mountInteractive('/')
    const runesRow = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('[ Runes ]'),
    )
    await click(runesRow)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    await act(async () => {
      router.history.back()
    })
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')).toBeNull())

    await unmount()
  })

  it('Escape closes the overlay and returns focus to the summon row', async () => {
    await awakenPastIntro()

    const { container, unmount } = await mountInteractive('/')
    const runesRow = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('[ Runes ]'),
    )
    // happy-dom, unlike a real browser, doesn't focus a button as a side
    // effect of a dispatched click — done explicitly so the overlay's
    // "what had focus before opening" capture has something real to return.
    runesRow?.focus()
    await click(runesRow)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(runesRow)

    await unmount()
  })

  it('a tap on the scrim closes the overlay', async () => {
    await awakenPastIntro()

    const { container, unmount } = await mountInteractive('/')
    const runesRow = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('[ Runes ]'),
    )
    await click(runesRow)
    const scrim = container.querySelector('[role="dialog"]')?.parentElement
    if (!scrim) throw new Error('overlay scrim not found')

    await act(async () => {
      scrim.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(container.querySelector('[role="dialog"]')).toBeNull()

    await unmount()
  })

  it('the Calendar window mounts from its summon row on a fresh hunter, with nothing cleared yet', async () => {
    await awakenPastIntro()

    const { container, unmount } = await mountInteractive('/')
    const calendarRow = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('[ Calendar ]'),
    )
    await click(calendarRow)

    expectRendered(container.innerHTML)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    await unmount()
  })

  it('the Calendar window mounts by URL with a cleared gate behind it', async () => {
    await awakenPastIntro()
    await useApp.getState().startGate('ppl-monday-push-a')
    await useApp.getState().logSet({ exerciseId: 'incline-barbell-press', weight: 60, reps: 8 })
    await useApp.getState().finishGate()
    // The gate-cleared notification takes the overlay slot; this test is about the window under it.
    useApp.setState({ messages: [] })
    expect(useApp.getState().trainingLog.daysTrained).toBe(1)

    const { container, unmount } = await mountInteractive('/?window=calendar')

    expectRendered(container.innerHTML)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    await unmount()
  })

  it('the Measurements window mounts from its summon row, with only the Awakening reading behind it', async () => {
    await awakenPastIntro()

    const { container, unmount } = await mountInteractive('/')
    const row = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('[ Measurements ]'),
    )
    await click(row)

    expectRendered(container.innerHTML)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    await unmount()
  })

  it('the Measurements window mounts by URL after a second measurement', async () => {
    await awakenPastIntro()
    await useApp.getState().completeReawakeningTest({ weightKg: 70, waistCm: 80 })
    // The completion notice takes the overlay slot; this test is about the window under it.
    useApp.setState({ messages: [] })

    const { container, unmount } = await mountInteractive('/?window=measurements')

    expectRendered(container.innerHTML)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    await unmount()
  })

  it('a notification window and a summoned window never render together', async () => {
    await awakenPastIntro()

    const { container, unmount } = await mountInteractive('/')
    const runesRow = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('[ Runes ]'),
    )
    await click(runesRow)
    expect(container.querySelectorAll('[role="dialog"]').length).toBe(1)

    await act(async () => {
      useApp.getState().pushMessage({ title: '[A new Daily Quest awaits.]', tone: 'system', kind: 'window' })
    })
    expect(container.querySelectorAll('[role="dialog"]').length).toBe(1)
    expect(container.textContent).toContain('A new Daily Quest awaits')

    await unmount()
  })
})

describe('the swap sheet (commit 6b2b0eb, rule 14)', () => {
  it('opens from a block\'s Swap button and lists ranked candidates without crashing', async () => {
    await useApp.getState().completeAwakening({
      profile: {
        sex: 'male',
        birthYear: 1998,
        heightCm: 178,
        unitPref: 'metric',
        trainingYears: 2,
        // Full-ish access, so Cable Crunch's block has real answers to show.
        equipmentAccess: ['barbell', 'dumbbell', 'machine', 'cable', 'bodyweight', 'pullup_bar', 'bench'],
      },
      bodyweightKg: 72,
    })
    await useApp.getState().startGate('ppl-wednesday-legs-a')

    const { container, unmount } = await mountInteractive('/gate')
    const swapButton = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Swap')
    await click(swapButton)

    expectRendered(container.innerHTML)
    // Every candidate row carries its tier badge; a rendered, non-empty sheet
    // has at least one, distinguishing this from the empty-result state below.
    // (Bottom-nav tabs are also <li>s, so counting those would prove nothing.)
    expect(container.textContent).toContain('Tier ')

    await unmount()
  })

  it('shows the empty-result state, rather than crashing, for a block with genuinely no answer', async () => {
    await useApp.getState().completeAwakening({
      profile: {
        sex: 'male',
        birthYear: 1998,
        heightCm: 178,
        unitPref: 'metric',
        trainingYears: 2,
        // Bodyweight, no bar: this seeds the bodyweight routine set
        // (domain/equipment.ts's isBodyweightProgramme), and Pull-ups' block
        // has no answer at all under it — see the exception list in
        // substitution.test.ts's coverage guarantee.
        equipmentAccess: ['bodyweight'],
      },
      bodyweightKg: 72,
    })
    await useApp.getState().startGate('bw-tuesday-pull')

    const { container, unmount } = await mountInteractive('/gate')
    const swapButton = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Swap')
    await click(swapButton)

    expectRendered(container.innerHTML)
    expect(container.textContent).not.toContain('Tier ')

    await unmount()
  })
})

describe('QR scanning on /link (m6-plan commit 5, rule 14)', () => {
  it('opens the scanner from Scan a code and degrades to a message with no camera, rather than crashing', async () => {
    await awaken()

    const { container, unmount } = await mountInteractive('/link')
    const scanButton = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Scan a code',
    )
    await click(scanButton)

    // happy-dom has no navigator.mediaDevices, so openRearCamera resolves to
    // null — the real "no camera on this device" path, not a mocked one.
    await vi.waitFor(() => expect(container.textContent).toContain('No camera available'))
    expectRendered(container.innerHTML)

    await unmount()
  })
})

describe('the rest-timer dock lives in the shell (m10-plan commit 0, F19)', () => {
  afterEach(() => clearRestTimer())

  it('renders on the Status route while a timer started elsewhere is running', async () => {
    await awaken()
    startRestTimer(90, 'Back Squat')

    const { container, unmount } = await mountInteractive('/')
    expectRendered(container.innerHTML)
    expect(container.textContent).toContain('Skip rest')

    await unmount()
  })

  it('renders nothing when idle', async () => {
    await awaken()

    const { container, unmount } = await mountInteractive('/')
    expect(container.textContent).not.toContain('Skip rest')

    await unmount()
  })
})

describe('a gate already cleared today does not re-offer Start Gate', () => {
  it('shows Cleared on revisit instead of Start Gate again', async () => {
    // Pinned to a Monday, not whatever day the suite happens to run on —
    // Sunday is deliberately absent from SEED_ROUTINES (rest day) and this
    // test needs a real training day, unrelated to rest-day behaviour.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 0, 5, 10, 0).getTime()) // Monday 5 Jan 2026

    await awaken()

    const today = useApp.getState().today
    const todaysRoutine = useApp
      .getState()
      .routines.find((r) => r.dayOfWeek === dayOfWeekForKey(today))
    if (!todaysRoutine) throw new Error('seed produced no routine for today — pick a different fake date')

    await useApp.getState().startGate(todaysRoutine.id)
    await useApp.getState().finishGate()
    expect(useApp.getState().activeSessionId).toBeNull()

    const { container, unmount } = await mountInteractive('/gate')
    expectRendered(container.innerHTML)
    expect(container.textContent).toContain('Cleared')
    expect(container.textContent).not.toContain('Start Gate')

    await unmount()
    vi.useRealTimers()
  })
})
