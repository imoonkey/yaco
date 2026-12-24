/** The longest time that a run can hold the next one: a request can hang after a change
 *  of the network or a sleep of the device. */
const LIMIT_MS = 30_000

/** Run `task` one at a time. Calls during a run share one more run after it, so the
 *  returned promise settles after a run that started after the call. At the limit `signal`
 *  aborts and the run counts as ended: the task must not use an answer after that. */
export function coalesce(task: (signal: AbortSignal) => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null
  let next: Promise<void> | null = null

  const run = async () => {
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(() => controller.abort(), LIMIT_MS)
    const limit = new Promise<void>(resolve => { signal.addEventListener('abort', () => resolve()) })
    try {
      await Promise.race([task(signal), limit])
    } finally {
      clearTimeout(timer)
      running = null
    }
  }

  const call = (): Promise<void> => {
    if (!running) return (running = run())
    next ??= running.then(() => { next = null; return call() })
    return next
  }
  return call
}

/** `next`, or `prev` when both have the same JSON: React then has nothing to render. */
export function keepEqual<T>(prev: T, next: T): T {
  return JSON.stringify(prev) === JSON.stringify(next) ? prev : next
}
