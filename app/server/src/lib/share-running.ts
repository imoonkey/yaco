/** Callers with the same key share one call of `run` while it runs. */
export function shareRunning<T>(running: Map<string, Promise<T>>, key: string, run: () => Promise<T>): Promise<T> {
  let shared = running.get(key)
  if (!shared) {
    shared = run().finally(() => { running.delete(key) })
    running.set(key, shared)
  }
  return shared
}

export type Runs<T> = Map<string, { running: Promise<T>; next: Promise<T> | null }>

/** One `run` at a time for each key. Callers during a run share one more run after it, so
 *  each caller gets the result of a run that started after its call. */
export function shareNext<T>(runs: Runs<T>, key: string, run: () => Promise<T>): Promise<T> {
  const current = runs.get(key)
  if (current) {
    const again = () => shareNext(runs, key, run)
    return (current.next ??= current.running.then(again, again))
  }
  const running = run().finally(() => { runs.delete(key) })
  runs.set(key, { running, next: null })
  return running
}
