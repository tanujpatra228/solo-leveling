/**
 * The Hunter License Key screen — System Link setup (m6-plan commit 4).
 *
 * The loss warning comes first, before the key or anything else on the
 * screen: there is no account and no password reset, so a hunter needs to
 * see the stakes before being shown the thing worth protecting (F4).
 */
import { useState } from 'react'
import { createRoute } from '@tanstack/react-router'
import { QrScanner } from '../../components/QrScanner'
import { SystemPanel } from '../../components/SystemPanel'
import { SystemWindow } from '../../components/SystemWindow'
import { TransferQr } from '../../components/TransferQr'
import { PRIMARY_BUTTON } from '../../components/buttonStyles'
import { isInstalled, isIOS } from '../../platform/capabilities'
import { formatLicenseKey } from '../../sync/identity'
import type { SyncStatus } from '../state'
import { useApp } from '../state'
import { useInstallPrompt } from '../useInstallPrompt'
import { rootRoute } from './root'

export const linkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/link',
  component: LinkScreen,
})

const STATUS_LABEL: Record<SyncStatus, string> = {
  idle: 'Not yet synced',
  syncing: 'Syncing…',
  ok: 'Up to date',
  failed: 'Sync failed. Will retry on its own.',
  offline: 'Offline. Will catch up when reconnected.',
}

/** "3 min ago", not a raw timestamp — this is a status line, not a log. */
function formatSyncedAt(at: number | null): string {
  if (at === null) return 'never'
  const minutes = Math.round((Date.now() - at) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return new Date(at).toLocaleDateString()
}

function LinkScreen() {
  const identity = useApp((s) => s.identity)
  const settings = useApp((s) => s.settings)
  const syncStatus = useApp((s) => s.syncStatus)
  const lastSyncedAt = useApp((s) => s.lastSyncedAt)
  const updateSettings = useApp((s) => s.updateSettings)
  const syncNow = useApp((s) => s.syncNow)
  const forgetMirror = useApp((s) => s.forgetMirror)
  const requestPairing = useApp((s) => s.requestPairing)
  const startTransfer = useApp((s) => s.startTransfer)
  const [forgetting, setForgetting] = useState(false)
  const [forgotten, setForgotten] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [pairMessage, setPairMessage] = useState<string | null>(null)
  const [transfer, setTransfer] = useState<
    { step: 'idle' } | { step: 'uploading' } | { step: 'ready'; url: string; until: number } | { step: 'failed'; message: string }
  >({ step: 'idle' })
  const { available: installAvailable, install } = useInstallPrompt()

  // Always set by the time this route is reachable — `load()` mints it
  // before `ready` flips true. The guard is for the type, not the runtime.
  if (!identity) return null

  async function toggleSync() {
    const syncEnabled = !settings.syncEnabled
    await updateSettings({ syncEnabled })
    if (syncEnabled) syncNow()
  }

  async function showTransferCode() {
    setTransfer({ step: 'uploading' })
    const result = await startTransfer()
    setTransfer(
      result.ok
        ? { step: 'ready', url: result.url, until: result.expiresAt }
        : { step: 'failed', message: result.message },
    )
  }

  async function forget() {
    if (forgetting) return
    const confirmed = window.confirm(
      'Forget this mirror? Every row it holds for this key is deleted from the server. ' +
        'Nothing on this device changes — your log, your level and your stats are untouched.',
    )
    if (!confirmed) return

    setForgetting(true)
    const ok = await forgetMirror()
    setForgetting(false)
    setForgotten(ok)
  }

  function handleScanned(rawValue: string) {
    setScanning(false)
    if (!requestPairing(rawValue)) {
      setPairMessage('That is not a transfer code. On your other phone, open Link and tap “Move to another phone”.')
    }
  }

  return (
    <div className="flex flex-col gap-6 p-4">
      <SystemWindow title="System Link" strong index={0}>
        <p className="text-sm text-danger">
          This key is the only way back to your mirrored history. There is no account and no
          password reset — lose the key, and the mirror is gone with it. Your training log on this
          device is never at risk: everything below only touches the second copy kept on the
          server.
        </p>
      </SystemWindow>

      <SystemWindow title="Move to another phone" index={1}>
        {transfer.step === 'ready' ? (
          <div className="flex flex-col gap-3 text-center">
            <TransferQr payload={transfer.url} />
            <p className="text-sm text-ink">Scan this with the other phone’s normal camera and open the link.</p>
            <p className="text-xs text-ink-faint">
              Your whole account opens there, ready to use. The code works once, until{' '}
              {new Date(transfer.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Anyone who
              scans it gets your account, so do not share a photo of it.
            </p>
          </div>
        ) : (
          <p className="text-xs text-ink-soft">
            Uploads your account, then shows a code to scan with the new phone’s camera. This turns sync on, so both
            phones stay up to date afterwards.
          </p>
        )}
        {transfer.step === 'failed' ? <p className="mt-3 text-xs text-danger">{transfer.message}</p> : null}
        <button
          type="button"
          disabled={transfer.step === 'uploading'}
          onClick={() => void showTransferCode()}
          className={`mt-3 ${PRIMARY_BUTTON}`}
        >
          {transfer.step === 'uploading' ? 'Uploading…' : transfer.step === 'ready' ? 'New code' : 'Show the code'}
        </button>
      </SystemWindow>

      <SystemWindow title="Hunter License Key" index={1}>
        <p className="text-center font-system text-lg tracking-[0.15em] text-system">
          {formatLicenseKey(identity.licenseKey)}
        </p>
      </SystemWindow>

      <SystemWindow title="Sync" index={2}>
        <SystemPanel className="flex items-center justify-between">
          <span className="text-sm text-ink">Sync to the mirror</span>
          <button
            type="button"
            onClick={() => void toggleSync()}
            className={`rounded-full border px-3 py-1 font-system text-[10px] uppercase ${
              settings.syncEnabled ? 'border-system text-system' : 'border-panel-edge text-ink-faint'
            }`}
          >
            {settings.syncEnabled ? 'On' : 'Off'}
          </button>
        </SystemPanel>

        {settings.syncEnabled ? (
          <SystemPanel className="mt-3 flex flex-col gap-2">
            <div className="flex items-center justify-between font-system text-[10px] text-ink-faint uppercase">
              <span>{STATUS_LABEL[syncStatus]}</span>
              <span>last synced {formatSyncedAt(lastSyncedAt)}</span>
            </div>
            <button
              type="button"
              onClick={() => syncNow()}
              disabled={syncStatus === 'syncing'}
              className="self-start rounded border border-panel-edge px-3 py-1.5 font-system text-[10px] text-ink-faint uppercase disabled:opacity-30"
            >
              Sync now
            </button>
          </SystemPanel>
        ) : null}
      </SystemWindow>

      <SystemWindow title="System Feedback" index={3}>
        <SystemPanel className="flex items-center justify-between">
          <span className="text-sm text-ink">Tap sound</span>
          <button
            type="button"
            onClick={() => void updateSettings({ soundEnabled: !settings.soundEnabled })}
            className={`rounded-full border px-3 py-1 font-system text-[10px] uppercase ${
              settings.soundEnabled ? 'border-system text-system' : 'border-panel-edge text-ink-faint'
            }`}
          >
            {settings.soundEnabled ? 'On' : 'Off'}
          </button>
        </SystemPanel>
        <SystemPanel className="mt-3 flex items-center justify-between">
          <span className="text-sm text-ink">Haptics</span>
          <button
            type="button"
            onClick={() => void updateSettings({ hapticsEnabled: !settings.hapticsEnabled })}
            className={`rounded-full border px-3 py-1 font-system text-[10px] uppercase ${
              settings.hapticsEnabled ? 'border-system text-system' : 'border-panel-edge text-ink-faint'
            }`}
          >
            {settings.hapticsEnabled ? 'On' : 'Off'}
          </button>
        </SystemPanel>
      </SystemWindow>

      <SystemWindow title="Install App" index={4}>
        <SystemPanel className="flex flex-col gap-2">
          {installAvailable ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-ink">Install to Home Screen</span>
              <button
                type="button"
                onClick={() => void install()}
                className="rounded-full border border-system px-3 py-1 font-system text-[10px] text-system uppercase"
              >
                Install
              </button>
            </div>
          ) : isIOS() && !isInstalled() ? (
            <p className="text-xs text-ink-soft">
              iOS has no automatic install prompt. In Safari, tap the Share icon, then "Add to Home
              Screen".
            </p>
          ) : (
            <p className="text-xs text-ink-faint">
              {isInstalled() ? 'Already installed.' : 'Not offered by this browser yet.'}
            </p>
          )}
        </SystemPanel>
      </SystemWindow>

      <SystemWindow title="Scan from this phone" index={5}>
        <SystemPanel className="flex flex-col gap-2">
          <p className="text-xs text-ink-soft">
            If the camera app will not open the link, scan the other phone’s code here instead.
          </p>
          {scanning ? (
            <QrScanner onDecode={handleScanned} onCancel={() => setScanning(false)} />
          ) : (
            <button
              type="button"
              onClick={() => {
                setPairMessage(null)
                setScanning(true)
              }}
              className="self-start rounded border border-panel-edge px-3 py-1.5 font-system text-[10px] text-ink-faint uppercase"
            >
              Scan a code
            </button>
          )}
          {pairMessage ? <p className="text-xs text-ink-soft">{pairMessage}</p> : null}
        </SystemPanel>
      </SystemWindow>

      <SystemWindow title="Forget the mirror" index={6}>
        <SystemPanel className="flex flex-col gap-2">
          <p className="text-xs text-ink-soft">
            Deletes every row this key has mirrored on the server. Nothing on this device changes —
            your level, your log and your stats stay exactly as they are.
          </p>
          <button
            type="button"
            onClick={() => void forget()}
            disabled={forgetting}
            className="self-start rounded border border-danger/60 px-3 py-1.5 font-system text-[10px] text-danger uppercase disabled:opacity-30"
          >
            Forget the mirror
          </button>
          {forgotten ? <p className="text-xs text-good">Mirror forgotten.</p> : null}
        </SystemPanel>
      </SystemWindow>
    </div>
  )
}
