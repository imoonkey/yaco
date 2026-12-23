/** One encrypted push message to one device. `web-push` does the encryption
 *  (RFC 8291) and the signature (RFC 8292); the request is ours, so that it can
 *  refuse redirects. */

import { createHmac } from 'node:crypto'
import { generateRequestDetails, type VapidKeys } from 'web-push'
import type { AttentionItem } from '../attention-projection'
import type { PushSubscription } from './subscription'

/** A push service requires a contact. It is a fixed neutral value: the service
 *  must not learn who runs this server. Apple refuses `localhost`. */
const VAPID_SUBJECT = 'mailto:push@example.com'
/** How long the push service keeps a message for a device that is offline. */
const TTL_SECONDS = 4 * 60 * 60
const REQUEST_TIMEOUT_MS = 10_000
const BODY_MAX_CHARS = 120

/** What `sw.js` receives. `tag`, `project` and `session` identify and route the
 *  notification; `title` and `body` are all the text it carries. */
export interface PushMessage {
  title: string
  body: string
  tag: string
  project: string
  session: string
}

export type PushItem = AttentionItem & { subject: { kind: 'session' } }

export function messageFor(item: PushItem): PushMessage {
  const { project, sessionName } = item.subject
  const text = [...item.message.replace(/\s+/g, ' ')]
  return {
    title: `${sessionName} · ${item.title}`,
    body: text.length > BODY_MAX_CHARS ? `${text.slice(0, BODY_MAX_CHARS - 1).join('')}…` : text.join(''),
    tag: item.generation,
    project,
    session: sessionName,
  }
}

/** Send, and return the status of the push service. */
export async function sendPush(subscription: PushSubscription, message: PushMessage, vapid: VapidKeys): Promise<number> {
  const request = generateRequestDetails(subscription, JSON.stringify(message), {
    vapidDetails: { subject: VAPID_SUBJECT, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
    TTL: TTL_SECONDS,
    urgency: 'high',
    // The service keeps only the newest undelivered message of a topic, so an
    // offline device does not get the old states of a session.
    // The key stops the service from testing guessed names against the topic.
    topic: createHmac('sha256', vapid.privateKey).update(`${message.project}::${message.session}`).digest('base64url').slice(0, 32),
  })
  const response = await fetch(request.endpoint, {
    method: request.method,
    headers: request.headers as Record<string, string>,
    body: new Uint8Array(request.body!),
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  await response.body?.cancel()
  return response.status
}
