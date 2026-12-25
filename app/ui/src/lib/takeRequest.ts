let last = 0
const taken = new Set<number>()

export const newRequestKey = (): number => ++last

/** True one time for each request: the screen keeps the last one, and its pane can mount after it or
 * again. */
export function takeRequest(key: number | undefined): boolean {
  if (key === undefined || taken.has(key)) return false
  taken.add(key)
  return true
}
