// A write that gets no answer can still have been done: it is never sent again, and what the user
// reads says neither "done" nor "failed". The browser can send it again by itself: the server does
// one id once.
import { toast } from 'sonner'
import { assertOk, ApiError, errorText } from './apiError'
import { answerCount } from './liveFetch'

/** Longer than each time limit of the server for an ordinary write. The delete of a very
 *  large folder has none there. */
export const WRITE_LIMIT_MS = 40_000

/** The server gives 60 s to what waits for a send of the same session. */
export const SESSION_LIMIT_MS = 70_000

export class NoAnswerError extends Error {
  constructor() {
    super('No answer from the server. It is not certain that this was done.')
    this.name = 'NoAnswerError'
  }
}

/** Then the page asks the server, because a dead connection gives no error. */
const ASK_AFTER_MS = 10_000
const ASK_LIMIT_MS = 10_000
const ASK_PAUSE_MS = 2000
/** Of a network that brings other answers and not this one. */
const ASK_TOTAL_MS = 120_000

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
/** `crypto.randomUUID` needs HTTPS. */
const newId = () => [...crypto.getRandomValues(new Uint32Array(4))].map(n => n.toString(36)).join('-')

/** A proxy in front of the server lost it. An error of the server itself has a reason. */
const isFromProxy = ({ status, body }: ApiError) => status >= 502 && status <= 504 && typeof body.error !== 'string'

export async function write<T>(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, limitMs = WRITE_LIMIT_MS, id = newId(),
): Promise<{ status: number; data: T }> {
  const isBlob = body instanceof Blob
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), limitMs)
  try {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': isBlob ? 'application/octet-stream' : 'application/json', 'X-Request-Id': id },
      body: isBlob ? body : body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    })
    await assertOk(res)
    return { status: res.status, data: (res.status === 204 ? undefined : await res.json()) as T }
  } catch (e) {
    if (e instanceof ApiError && !isFromProxy(e)) throw e
    console.warn(`[write] ${method} ${url}:`, e)
    throw new NoAnswerError()
  } finally {
    clearTimeout(timer)
  }
}

type Outcome = { answer: { status: number; body: unknown } } | { knownMs: number }

/** What became of a write whose answer is lost. Without a network it waits for one, and the time
 * until then does not count. */
async function askFor<T>(id: string, ageMs: () => number): Promise<T> {
  let outcome: Outcome | null = null
  let askedMs = 0
  while (outcome === null) {
    const [answers, startedAt] = [answerCount(), performance.now()]
    outcome = await write<Outcome>('DELETE', `/api/requests/${id}`, undefined, ASK_LIMIT_MS).then(({ data }) => data, async (e: unknown) => {
      if (e instanceof ApiError) throw new NoAnswerError() // The server is older than this page.
      await sleep(ASK_PAUSE_MS)
      return null
    })
    if (outcome === null && answerCount() !== answers) askedMs += Math.min(performance.now() - startedAt, ASK_LIMIT_MS + ASK_PAUSE_MS) // A page can sleep.
    if (askedMs >= ASK_TOTAL_MS) throw new NoAnswerError()
  }
  if ('answer' in outcome) {
    const { status, body } = outcome.answer
    if (status >= 400) throw new ApiError(status, body as Record<string, unknown> ?? {})
    return body as T
  }
  throw ageMs() < outcome.knownMs ? new ApiError(408, { error: 'The connection was lost.' }) : new NoAnswerError()
}

const isNoAnswer = (e: unknown) => e instanceof NoAnswerError

/** A POST that the user must not do twice by mistake: it ends when it is known what became of it. */
export async function sureWrite<T>(url: string, body: unknown, limitMs: number): Promise<T> {
  const id = newId()
  const [sentAt, startedAt] = [Date.now(), performance.now()]
  // One clock can jump, and the other one can stand still while a phone sleeps.
  const ageMs = () => Math.max(Date.now() - sentAt, performance.now() - startedAt)
  const sent = write<T>('POST', url, body, limitMs, id).then(({ data }) => data)
  const hasAnswer = await Promise.race([sent.then(() => true, e => !isNoAnswer(e)), sleep(ASK_AFTER_MS)])
  if (hasAnswer) return sent
  const asked = askFor<T>(id, ageMs)
  // Either one can know it, and the other one can fail to tell.
  return Promise.race([
    sent.catch((e: unknown) => (isNoAnswer(e) ? asked : Promise.reject(e))),
    asked.catch((e: unknown) => (isNoAnswer(e) ? sent : Promise.reject(e))),
  ])
}

/** The user can be busy with something else when the limit ends, so that toast stays until it is
 * closed. */
export function toastFailure(what: string, e: unknown, id?: string): void {
  if (e instanceof NoAnswerError) {
    toast.error(`${what[0]!.toUpperCase()}${what.slice(1)}: ${e.message}`, { id, duration: Infinity, closeButton: true })
  } else {
    toast.error(`Failed to ${what}: ${errorText(e)}`, { id })
  }
}
