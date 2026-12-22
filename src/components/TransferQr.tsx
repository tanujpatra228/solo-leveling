/** Renders the transfer link as a QR code. `qrcode` is bundled so it works the moment the code is ready. */
import { useEffect, useState } from 'react'
import QRCode from 'qrcode'

export function TransferQr({ payload }: { payload: string }) {
  const [dataUrl, setDataUrl] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    QRCode.toDataURL(payload, { margin: 4, width: 240 })
      .then((url) => {
        if (!cancelled) setDataUrl(url)
      })
      .catch(() => {
        if (!cancelled) setDataUrl(null)
      })
    return () => {
      cancelled = true
    }
  }, [payload])

  if (!dataUrl) return null

  return (
    <img
      src={dataUrl}
      width={240}
      height={240}
      alt="QR code that moves this account to another phone"
      className="mx-auto rounded-none"
    />
  )
}
