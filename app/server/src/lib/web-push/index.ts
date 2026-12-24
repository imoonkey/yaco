/** Web Push: notifications for a device on which no page of the app is open. */

import { setTimeout as sleep } from 'node:timers/promises'
import { webPushFile } from 'yaco-cli/core/paths'
import { messageFor, sendPush, type PushItem, type PushMessage } from './send'
import { PushStore } from './store'
import type { PushSubscription } from './subscription'

export const pushStore = new PushStore(webPushFile())

const RETRY_DELAY_MS = 2_000

/** Send to one device, with one more try when the push service did not take the message.
 *  The log never holds the endpoint: it is a capability URL, and an error object can
 *  carry it. */
async function sendTo(subscription: PushSubscription, message: PushMessage, retry = true): Promise<void> {
  let problem: string
  let temporary = true
  try {
    const status = await sendPush(subscription, message, await pushStore.vapidKeys())
    if (status === 404 || status === 410) return await pushStore.remove(subscription.endpoint)
    if (status < 300) return
    problem = `the push service answered ${status}`
    temporary = status === 429 || status >= 500
  } catch (err) {
    problem = `send failed: ${err instanceof Error ? err.name : 'unknown error'}`
  }
  if (!retry || !temporary) return console.warn(`[web-push] ${problem}`)
  await sleep(RETRY_DELAY_MS)
  await sendTo(subscription, message, false)
}

export async function deliverPush(item: PushItem, shownOn: ReadonlySet<string>): Promise<void> {
  const subscriptions = await pushStore.subscriptions()
  const targets = subscriptions.filter((s) => !shownOn.has(s.endpoint))
  const message = messageFor(item)
  await Promise.all(targets.map((subscription) => sendTo(subscription, message)))
}
