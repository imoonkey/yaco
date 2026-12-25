// A write that gets no answer can still have been done: it is never sent again, and what the user
// reads says neither "done" nor "failed".
import { toast } from 'sonner'
import { assertOk, ApiError, errorText } from './apiError'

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

/** A proxy in front of the server lost it. An error of the server itself has a reason. */
const isFromProxy = ({ status, body }: ApiError) => status >= 502 && status <= 504 && typeof body.error !== 'string'

export async function write<T>(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, limitMs = WRITE_LIMIT_MS,
): Promise<{ status: number; data: T }> {
  const isBlob = body instanceof Blob
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), limitMs)
  try {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': isBlob ? 'application/octet-stream' : 'application/json' },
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

/** The user can be busy with something else when the limit ends, so that toast stays until it is
 * closed. */
export function toastFailure(what: string, e: unknown, id?: string): void {
  if (e instanceof NoAnswerError) {
    toast.error(`${what[0]!.toUpperCase()}${what.slice(1)}: ${e.message}`, { id, duration: Infinity, closeButton: true })
  } else {
    toast.error(`Failed to ${what}: ${errorText(e)}`, { id })
  }
}
