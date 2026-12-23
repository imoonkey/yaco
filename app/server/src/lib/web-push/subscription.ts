/** A push subscription as a client sends it. The server later sends requests to
 *  `endpoint`, so this is the SSRF boundary: only the push services that browsers
 *  use are accepted, and nothing else in the URL is free for the client to choose
 *  a target with. */

import { ECDH } from 'node:crypto'

export interface PushSubscription {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

/** Exact hosts, or a domain with a leading dot for the hosts under it. */
const PUSH_SERVICE_HOSTS = [
  'fcm.googleapis.com', // Chrome, Edge on Android, Brave, Samsung
  'jmt17.google.com', // Chromium development channels
  '.push.apple.com', // Safari, iOS Home Screen apps
  '.push.services.mozilla.com', // Firefox
  '.notify.windows.com', // Edge on Windows
]
const MAX_ENDPOINT_LENGTH = 2048

export function isPushServiceEndpoint(endpoint: string): boolean {
  if (endpoint.length > MAX_ENDPOINT_LENGTH || !URL.canParse(endpoint)) return false
  const url = new URL(endpoint)
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false
  return PUSH_SERVICE_HOSTS.some((host) => (host.startsWith('.') ? url.hostname.endsWith(host) : url.hostname === host))
}

/** Decode an unpadded base64url value, or null when it is not one. */
export function decodeKey(value: unknown): Buffer | null {
  if (typeof value !== 'string') return null
  const bytes = Buffer.from(value, 'base64url')
  return bytes.toString('base64url') === value ? bytes : null
}

/** An uncompressed point that is on the P-256 curve. */
export function isPublicKey(value: unknown): value is string {
  const bytes = decodeKey(value)
  if (bytes?.length !== 65 || bytes[0] !== 0x04) return false
  try {
    ECDH.convertKey(bytes, 'prime256v1')
    return true
  } catch {
    return false
  }
}

/** The subscription in `body`, or null when any part of it is not acceptable. */
export function parseSubscription(body: unknown): PushSubscription | null {
  const { endpoint, keys } = (body ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } | null }
  if (typeof endpoint !== 'string' || !isPushServiceEndpoint(endpoint)) return null
  if (!isPublicKey(keys?.p256dh) || decodeKey(keys?.auth)?.length !== 16) return null
  return { endpoint, keys: { p256dh: keys!.p256dh as string, auth: keys!.auth as string } }
}
