/** The time since `since` (epoch ms) in one unit: `now`, `8m`, `3h`, `2d`. */
export function shortAge(since: number): string {
  const minutes = Math.floor((Date.now() - since) / 60_000)
  if (Number.isNaN(minutes)) return ''
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  return minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`
}
