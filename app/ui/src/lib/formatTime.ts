import { shortAge } from './shortAge'

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function formatRelativeTime(iso: string): string {
  const date = new Date(iso)
  if (Date.now() - date.getTime() < 31 * 86_400_000) return shortAge(date.getTime())
  return `${MONTH_NAMES[date.getMonth()]} ${date.getDate()}`
}
