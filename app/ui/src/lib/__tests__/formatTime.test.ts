import { afterEach, expect, it, vi } from 'vitest'
import { formatRelativeTime } from '../formatTime'

const DAY = 86_400_000
afterEach(() => vi.useRealTimers())

it('gives the age, and the date after 30 days', () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 25, 12) })
  const ages = [-5000, 59_999, 60_000, 3_600_000, DAY - 1, DAY, 31 * DAY - 1, 31 * DAY]
  expect(ages.map(age => formatRelativeTime(new Date(Date.now() - age).toISOString())))
    .toEqual(['now', 'now', '1m', '1h', '23h', '1d', '30d', 'Nov 24'])
})
