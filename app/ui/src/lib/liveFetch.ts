/** Reads without an answer. */
const waiting = new Set<AbortController>()
let answers = 0
let answersBefore = 0
let doubts = 0
/** After a new connection is open, an answer on a good one needs less. */
const ANSWER_MS = 2000

/** As `fetch`. After a sleep a request can wait on a dead connection without an error: it is sent
 * again when `resendUnanswered` tells that the server is there. One answer shows that the others are
 * only slow. */
export async function liveFetch(url: string, signal?: AbortSignal): Promise<Response> {
  for (;;) {
    const attempt = new AbortController()
    const sentAt = doubts
    const abort = () => attempt.abort()
    if (signal?.aborted) abort()
    signal?.addEventListener('abort', abort) // It stays, for the body.
    waiting.add(attempt)
    try {
      const response = await fetch(url, { signal: attempt.signal })
      if (sentAt === doubts) answers++
      return response
    } catch (e) {
      if (signal?.aborted || !attempt.signal.aborted) throw e
    } finally {
      waiting.delete(attempt)
    }
  }
}

/** It grows while the network brings answers. */
export const answerCount = (): number => answers

/** From now on, only an answer to a new read shows that the server can be reached: one from before a
 * sleep can wait in the browser. */
export function doubtConnection(): void {
  doubts++
  answersBefore = answers
}

/** Again and again with a longer wait, because the network can need some seconds. */
export function resendUnanswered(waitMs = ANSWER_MS): void {
  setTimeout(() => {
    if (answers !== answersBefore || waiting.size === 0) return
    for (const attempt of waiting) attempt.abort()
    resendUnanswered(waitMs * 2)
  }, waitMs)
}
