/** Web Push on this device: the subscription, and the reports that keep the server
 *  from sending a push for something that a page here has already shown. */

import { ApiError } from './apiError'

export type PushState =
  | 'on'
  | 'off'
  | 'denied'
  /** iOS gives push only to an app on the Home Screen. */
  | 'needs-install'
  | 'unsupported'
  /** The server did not answer, so the subscription cannot be checked. */
  | 'unknown'

function isIos(): boolean {
  // An iPad reports itself as a Mac; only the touch points tell them apart.
  return /iPhone|iPad/.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
}

/** What rules push out on this device, or null. */
function blocker(): PushState | null {
  if (isIos() && !window.matchMedia('(display-mode: standalone)').matches) return 'needs-install'
  // All of these are absent without HTTPS, too.
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported'
  return Notification.permission === 'denied' ? 'denied' : null
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!('serviceWorker' in navigator)) return null
  const registration = await navigator.serviceWorker.getRegistration()
  return await registration?.pushManager?.getSubscription() ?? null
}

async function post(path: string, body: unknown): Promise<void> {
  const res = await fetch(`/api/push/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})))
}

async function serverKey(): Promise<string> {
  const res = await fetch('/api/push/key')
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})))
  return (await res.json()).publicKey
}

/** A subscription works only with the server key that it was made with. */
function usesKey(subscription: PushSubscription, key: string): boolean {
  const bytes = new Uint8Array(subscription.options.applicationServerKey ?? new ArrayBuffer(0))
  const base64url = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return base64url === key
}

/** The state of this device. When push is on, this also gives the subscription to
 *  the server again, so a server that lost it gets it back. */
export async function syncPush(): Promise<PushState> {
  const blocked = blocker()
  if (blocked) return blocked
  try {
    const subscription = await currentSubscription()
    if (!subscription || !usesKey(subscription, await serverKey())) return 'off'
    await post('subscribe', subscription)
    return 'on'
  } catch (err) {
    console.warn('[webPush] sync failed:', err)
    return 'unknown'
  }
}

/** Turn push on. Call it directly from a tap: iOS asks for permission only then. */
export async function enablePush(): Promise<PushState> {
  const blocked = blocker()
  if (blocked) return blocked
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off'

  const key = await serverKey()
  await navigator.serviceWorker.register('/sw.js')
  const { pushManager } = await navigator.serviceWorker.ready
  const existing = await pushManager.getSubscription()
  if (existing && !usesKey(existing, key)) await existing.unsubscribe()
  await post('subscribe', await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }))
  return 'on'
}

export async function disablePush(): Promise<PushState> {
  const subscription = await currentSubscription()
  if (subscription) {
    await subscription.unsubscribe()
    await post('unsubscribe', { endpoint: subscription.endpoint })
  }
  return 'off'
}

/** Tell the server that this device has shown these attention generations. If the
 *  report is lost, the device gets a push for something it has shown: a repeat, and
 *  never a miss. */
export function reportShown(generations: string[]): void {
  if (generations.length === 0) return
  currentSubscription()
    .then((subscription) => subscription && post('shown', { endpoint: subscription.endpoint, generations }))
    .catch((err) => console.warn('[webPush] report failed:', err))
}
