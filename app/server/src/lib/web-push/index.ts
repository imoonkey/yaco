/** Web Push: notifications for a device on which no page of the app is open. */

import { webPushFile } from 'yaco-cli/core/paths'
import { PushQueue } from './queue'
import { messageFor, sendPush, type PushItem, type PushMessage } from './send'
import { PushStore } from './store'
import type { PushSubscription } from './subscription'

export const pushStore = new PushStore(webPushFile())

/** Send to one device. The log never holds the endpoint: it is a capability URL,
 *  and an error object can carry it. */
async function sendTo(subscription: PushSubscription, message: PushMessage): Promise<void> {
  try {
    const status = await sendPush(subscription, message, await pushStore.vapidKeys())
    if (status === 404 || status === 410) await pushStore.remove(subscription.endpoint)
    else if (status >= 300) console.warn(`[web-push] the push service answered ${status}`)
  } catch (err) {
    console.warn(`[web-push] send failed: ${err instanceof Error ? err.name : 'unknown error'}`)
  }
}

export async function deliverPush(item: PushItem, shownOn: ReadonlySet<string>): Promise<void> {
  const targets = (await pushStore.subscriptions()).filter((s) => !shownOn.has(s.endpoint))
  const message = messageFor(item)
  await Promise.all(targets.map((subscription) => sendTo(subscription, message)))
}

export const pushQueue = new PushQueue((item, shownOn) => {
  deliverPush(item, shownOn).catch((err: Error) => console.error(`[web-push] ${err.message}`))
})
