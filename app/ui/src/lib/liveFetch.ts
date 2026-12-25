/** Reads without an answer. */
const waiting = new Set<AbortController>()
let answers = 0
/** After a new connection is open, an answer on a good one needs less. */
const ANSWER_MS = 2000

/** As `fetch`. After a sleep a request can wait on a dead connection without an error: it is sent
 * again when `resendUnanswered` tells that the server is there. One answer shows that the others are
 * only slow. */
export async function liveFetch(url: string, signal?: AbortSignal): Promise<Response> {
  for (;;) {
    const attempt = new AbortController()
    const abort = () => attempt.abort()
    if (signal?.aborted) abort()
    signal?.addEventListener('abort', abort) // It stays, for the body.
    waiting.add(attempt)
    try {
      const response = await fetch(url, { signal: attempt.signal })
      answers++
      return response
    } catch (e) {
      if (signal?.aborted || !attempt.signal.aborted) throw e
    } finally {
      waiting.delete(attempt)
    }
  }
}

/** Again and again with a longer wait, because the network can need some seconds. */
export function resendUnanswered(waitMs = ANSWER_MS): void {
  const before = answers
  setTimeout(() => {
    if (answers !== before || waiting.size === 0) return
    for (const attempt of waiting) attempt.abort()
    resendUnanswered(waitMs * 2)
  }, waitMs)
}
