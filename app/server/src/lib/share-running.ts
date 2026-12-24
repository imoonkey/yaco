/** Callers with the same key share one call of `run` while it runs. */
export function shareRunning<T>(running: Map<string, Promise<T>>, key: string, run: () => Promise<T>): Promise<T> {
  let shared = running.get(key)
  if (!shared) {
    shared = run().finally(() => { running.delete(key) })
    running.set(key, shared)
  }
  return shared
}
