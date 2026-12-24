const tails = new Map<string, Promise<void>>()

/** Run `fn` after every earlier call with the same key has settled. */
export async function withKeyedLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve()
  let release!: () => void
  const next = new Promise<void>((r) => { release = r })
  tails.set(key, next)
  try {
    await prev
    return await fn()
  } finally {
    release()
    if (tails.get(key) === next) tails.delete(key)
  }
}
