/** Web Push: notifications for a device on which no page of the app is open. */

import { setTimeout as sleep } from 'node:timers/promises'
import { webPushFile } from 'yaco-cli/core/paths'
import { messageFor, sendPush, type PushItem, type PushMessage } from './send'
import { PushStore } from './store'
import type { PushSubscription } from './subscription'

export const pushStore = new PushStore(webPushFile())

const RETRY_DELAY_MS = 2_000

/** The newest message of each session on each device, while it is sent. */
const newest = new Map<string, PushMessage>()

/** Send to one device, with one more try when the push service did not take the message.
 *  The log never holds the endpoint: it is a capability URL, and an error object can
 *  carry it. */
async function sendTo(subscription: PushSubscription, message: PushMessage, shownOn: ReadonlySet<string>): Promise<void> {
  const { endpoint } = subscription
  const key = JSON.stringify([endpoint, message.project, message.session])
  newest.set(key, message)
  const problem = await trySend(subscription, message)
  if (problem?.temporary) {
    await sleep(RETRY_DELAY_MS)
    // The push service would replace a newer message of the session by this one.
    if (newest.get(key) === message && !shownOn.has(endpoint)) warn(await trySend(subscription, message))
  } else warn(problem)
  if (newest.get(key) === message) newest.delete(key)
}

interface Problem { text: string; temporary: boolean }

function warn(problem: Problem | null): void {
  if (problem) console.warn(`[web-push] ${problem.text}`)
}

async function trySend(subscription: PushSubscription, message: PushMessage): Promise<Problem | null> {
  try {
    const status = await sendPush(subscription, message, await pushStore.vapidKeys())
    if (status === 404 || status === 410) await pushStore.remove(subscription.endpoint)
    else if (status >= 300) return { text: `the push service answered ${status}`, temporary: status === 429 || status >= 500 }
    return null
  } catch (err) {
    return { text: `send failed: ${err instanceof Error ? err.name : 'unknown error'}`, temporary: true }
  }
}

export async function deliverPush(item: PushItem, shownOn: ReadonlySet<string>): Promise<void> {
  const subscriptions = await pushStore.subscriptions()
  const targets = subscriptions.filter((s) => !shownOn.has(s.endpoint))
  const message = messageFor(item)
  await Promise.all(targets.map((subscription) => sendTo(subscription, message, shownOn)))
}
