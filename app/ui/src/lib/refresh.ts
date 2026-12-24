/** After this time a run counts as lost (a request can hang over a sleep of the device). */
const LOST_MS = 15_000

/** Run `task` one at a time. Calls during a run share one more run after it, so the
 *  returned promise settles with a run that started after the call. */
export function coalesce(task: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null
  let next: Promise<void> | null = null
  let startedAt = 0

  const call = (): Promise<void> => {
    if (running && Date.now() - startedAt < LOST_MS) {
      next ??= running.then(() => { next = null; return call() })
      return next
    }
    next = null
    startedAt = Date.now()
    const run = task().finally(() => { if (running === run) running = null })
    running = run
    return run
  }
  return call
}

/** `next`, or `prev` when both have the same JSON: React then has nothing to render. */
export function keepEqual<T>(prev: T, next: T): T {
  return JSON.stringify(prev) === JSON.stringify(next) ? prev : next
}
