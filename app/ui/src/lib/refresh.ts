/** A request can hang after a change of the network or a sleep of the device. */
const LIMIT_MS = 30_000

/** Calls during a run share one more run after it, so the promise settles after a run that
 * started after the call. At the limit `signal` aborts: the task must not use an answer after
 * that. */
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

export function coalesceEach(task: (key: string, signal: AbortSignal) => Promise<void>): (key: string) => Promise<void> {
  const calls = new Map<string, () => Promise<void>>()
  return (key) => {
    const call = calls.get(key) ?? coalesce(signal => task(key, signal))
    calls.set(key, call)
    return call()
  }
}

/** With the same JSON `prev` stays, and React has nothing to render. */
export function keepEqual<T>(prev: T, next: T): T {
  return prev === next || JSON.stringify(prev) === JSON.stringify(next) ? prev : next
}
