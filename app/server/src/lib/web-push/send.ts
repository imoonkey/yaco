import { createHmac } from 'node:crypto'
import { generateRequestDetails, type VapidKeys } from 'web-push'
import type { AttentionItem } from '../attention-projection'
import { clampText, clampWidth } from '../plain-text'
import type { PushSubscription } from './subscription'

/** A push service requires a contact. It is a fixed neutral value: the service must not learn who
 * runs this server. Apple refuses `localhost`. */
const VAPID_SUBJECT = 'mailto:push@example.com'
const TTL_SECONDS = 4 * 60 * 60
const REQUEST_TIMEOUT_MS = 10_000
const BODY_MAX_CHARS = 120
/** A phone cuts the end of a long title, and the project is there. */
const TASK_MAX_COLUMNS = 40

export interface PushMessage {
  title: string
  body: string
  tag: string
  project: string
  /** Empty when the message is about more than one. */
  session: string
}

export type PushItem = AttentionItem & { subject: { kind: 'session' | 'sessions' } }

export function messageFor(item: PushItem): PushMessage {
  const { subject } = item
  const { project } = subject
  const session = subject.kind === 'session' ? subject.sessionName : ''
  const text = item.answer ?? item.message.replace(/\s+/g, ' ')
  const isPlainTurn = item.title === 'Your turn' || item.title === 'Replied'
  return {
    title: subject.kind === 'session' ? `${subject.task ? clampWidth(subject.task, TASK_MAX_COLUMNS) : session} · ${project}` : `${subject.sessions.length} ${subject.sessions.length === 1 ? 'session' : 'sessions'} stopped`,
    body: clampText(isPlainTurn ? text || 'Your turn' : [item.title, text].filter(Boolean).join(': '), BODY_MAX_CHARS),
    tag: item.generation,
    project,
    session,
  }
}

export async function sendPush(subscription: PushSubscription, message: PushMessage, vapid: VapidKeys): Promise<number> {
  const request = generateRequestDetails(subscription, JSON.stringify(message), {
    vapidDetails: { subject: VAPID_SUBJECT, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
    TTL: TTL_SECONDS,
    urgency: 'high',
    // The service keeps only the newest undelivered message of a topic, so an offline device does
    // not get the old states of a session. The key stops the service from testing guessed names
    // against the topic.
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
