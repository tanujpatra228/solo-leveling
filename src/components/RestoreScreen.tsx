/**
 * What opens when a transfer QR is scanned. On a new phone it goes straight to
 * work and lands on the Status Window, with no intro and no Awakening Test. On
 * a phone that already has a hunter it asks first, because opening a link must
 * never be enough to replace one.
 *
 * Finishes with a full page load rather than a state update: every screen then
 * starts from the new account, and nothing announces it as a sudden level-up.
 */
import { useEffect, useRef, useState } from 'react'
import { useApp } from '../app/state'
import type { PairingRequest } from '../sync/transfer'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from './buttonStyles'

export function RestoreScreen({
  request,
  onDone = () => window.location.replace('/'),
}: {
  request: PairingRequest
  onDone?: () => void
}) {
  const hasHunter = useApp((s) => s.profile !== null)
  const restoreAccount = useApp((s) => s.restoreAccount)
  const dismissPairing = useApp((s) => s.dismissPairing)
  const [working, setWorking] = useState(!hasHunter)
  const [error, setError] = useState<string | null>(null)
  const started = useRef(false)

  async function restore() {
    setError(null)
    setWorking(true)
    const result = await restoreAccount(request)
    if (result.ok) onDone()
    else {
      setError(result.message)
      setWorking(false)
    }
  }

  useEffect(() => {
    if (hasHunter || started.current) return
    started.current = true
    void restore()
  }, [])

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-void p-6 text-center text-ink">
      <p className="font-system text-xs tracking-[0.3em] text-system uppercase">The System</p>
      {working ? (
        <p className="animate-pulse text-sm text-ink-soft" role="status">
          Bringing your account to this phone…
        </p>
      ) : (
        <div className="flex w-full max-w-sm flex-col gap-4">
          <p className={`text-sm ${error ? 'text-danger' : 'text-ink-soft'}`} role={error ? 'alert' : undefined}>
            {error ??
              'This phone already has a hunter. Switch it to the account you scanned? Workouts logged here are kept and join that account. Gold, shadows, titles and quests from here are replaced by that account’s.'}
          </p>
          <button type="button" className={PRIMARY_BUTTON} onClick={() => void restore()}>
            {error ? 'Try again' : 'Switch to that account'}
          </button>
          <button type="button" className={SECONDARY_BUTTON} onClick={dismissPairing}>
            {hasHunter ? 'Keep this phone as it is' : 'Start as a new hunter instead'}
          </button>
        </div>
      )}
    </main>
  )
}
