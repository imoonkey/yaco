export interface LastAnswers<T> {
  get: (key: string) => T | null
  set: (key: string, answer: T) => void
}

/** The last answer for each key, for a view that opens again. It keeps the `limit` newest keys. */
export function lastAnswers<T>(limit: number): LastAnswers<T> {
  const kept = new Map<string, T>()
  return {
    get: key => kept.get(key) ?? null,
    set: (key, answer) => {
      kept.delete(key)
      kept.set(key, answer)
      if (kept.size > limit) kept.delete(kept.keys().next().value!)
    },
  }
}
