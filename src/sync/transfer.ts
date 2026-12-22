/**
 * The one-time code behind the "move to another phone" QR.
 *
 * The QR is a link, so the phone's ordinary camera opens it, and links end up
 * in browser and camera history. The Hunter License Key is permanent, so it is
 * never in there. The link carries a random code instead: half of its hash
 * names a row on the server, the other half encrypts the key stored in it. The
 * row works once and for ten minutes, after which the link opens nothing.
 *
 * The code sits after `#`, which browsers do not send to any server.
 */
import * as z from 'zod'
import { bearerFromSecret, decodeLicenseKey, encodeLicenseKey, generateHunterSecret, identityFromSecret, type Identity } from './identity'

const HASH_PREFIX = '#pair='

export type PairingRequest =
  | { kind: 'code'; code: string }
  /** The QR shown by versions before the link existed: the key itself, and no account state behind it. */
  | { kind: 'key'; key: string }

export function transferUrl(origin: string, code: string): string {
  return `${origin}/${HASH_PREFIX}${code}`
}

/** Reads a scanned QR or an opened link. Null when it is neither. */
export function parsePairing(raw: string): PairingRequest | null {
  const text = raw.trim()
  const legacy = /^hunter-license:([0-9A-Za-z-]+)$/.exec(text)
  if (legacy) return decodeLicenseKey(legacy[1]!) ? { kind: 'key', key: legacy[1]! } : null
  const at = text.indexOf(HASH_PREFIX)
  if (at === -1) return null
  const code = text.slice(at + HASH_PREFIX.length)
  return decodeLicenseKey(code) ? { kind: 'code', code } : null
}

const toHex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))

async function deriveFromCode(code: string): Promise<{ id: string; key: CryptoKey }> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-512', decodeLicenseKey(code) as BufferSource))
  const key = await crypto.subtle.importKey('raw', hash.slice(0, 32) as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt'])
  return { id: toHex(hash.slice(32)), key }
}

export type TransferResult<T> = ({ ok: true } & T) | { ok: false; message: string }

export async function createTransfer(
  identity: Identity,
  baseUrl = '',
): Promise<TransferResult<{ code: string; expiresAt: number }>> {
  const code = encodeLicenseKey(generateHunterSecret())
  const { id, key } = await deriveFromCode(code)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, identity.secret as BufferSource)
  const payload = toHex(iv) + toHex(new Uint8Array(sealed))

  try {
    const response = await fetch(`${baseUrl}/api/transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearerFromSecret(identity.secret)}` },
      body: JSON.stringify({ id, payload }),
    })
    const parsed = z.object({ expiresAt: z.number() }).safeParse(await response.json().catch(() => null))
    if (response.ok && parsed.success) return { ok: true, code, expiresAt: parsed.data.expiresAt }
    return { ok: false, message: 'The server could not create a code. Try again in a moment.' }
  } catch {
    return { ok: false, message: 'Could not reach the server. Check your connection and try again.' }
  }
}

export async function claimTransfer(code: string, baseUrl = ''): Promise<TransferResult<{ identity: Identity }>> {
  const { id, key } = await deriveFromCode(code)
  try {
    const response = await fetch(`${baseUrl}/api/transfer/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    })
    if (response.status === 410) {
      return { ok: false, message: 'This code has expired or was already used. Show a new one on your other phone and scan it again.' }
    }
    const parsed = z.object({ payload: z.string() }).safeParse(await response.json().catch(() => null))
    if (!response.ok || !parsed.success) return { ok: false, message: 'The server could not read this code. Try again in a moment.' }

    const bytes = fromHex(parsed.data.payload)
    const secret = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12))
    return { ok: true, identity: await identityFromSecret(new Uint8Array(secret)) }
  } catch {
    return { ok: false, message: 'Could not reach the server. Check your connection and try again.' }
  }
}
