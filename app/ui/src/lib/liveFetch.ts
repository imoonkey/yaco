/** Reads without an answer. */
const waiting = new Set<AbortController>()
/** After a new connection is open, an answer on a good one needs less. */
const ANSWER_MS = 2000

/** As `fetch`. After a sleep a request can wait on a dead connection without an error: it is sent
 * again when `resendUnanswered` tells that the server is there. */
export async function liveFetch(url: string, signal?: AbortSignal): Promise<Response> {
  for (;;) {
    const attempt = new AbortController()
    const abort = () => attempt.abort()
    if (signal?.aborted) abort()
    signal?.addEventListener('abort', abort) // It stays, for the body.
    waiting.add(attempt)
    try {
      return await fetch(url, { signal: attempt.signal })
    } catch (e) {
      if (signal?.aborted || !attempt.signal.aborted) throw e
    } finally {
      waiting.delete(attempt)
    }
  }
}

export function resendUnanswered(): void {
  const sent = [...waiting]
  setTimeout(() => { for (const attempt of sent) if (waiting.has(attempt)) attempt.abort() }, ANSWER_MS)
}
