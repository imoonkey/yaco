let taken = 0

/** True one time for each request: the screen keeps the last one, and its pane can mount after it or
 * again. A key is the time of its request. */
export function takeInsert(key: number | undefined): boolean {
  if (key === undefined || key <= taken) return false
  taken = key
  return true
}
