const clock = (date: Date): string => date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
const day = (date: Date): string => date.toLocaleDateString([], { day: 'numeric', month: 'short' })

export const clockTime = (ts: string): string => clock(new Date(ts))

/** The time of today, or the day. */
export function shortTime(ts: string): string {
  const date = new Date(ts)
  return date.toDateString() === new Date().toDateString() ? clock(date) : day(date)
}

export function fullTime(ts: string): string {
  const date = new Date(ts)
  return `${day(date)} ${date.getFullYear()}, ${clock(date)}`
}
