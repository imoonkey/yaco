import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { matchesCron, nextCronTime, parseCron } from '../../../src/lib/core/schedule/cron.ts'

const originalZone = process.env.TZ
beforeAll(() => { process.env.TZ = 'America/Los_Angeles' })
afterAll(() => {
  if (originalZone === undefined) delete process.env.TZ
  else process.env.TZ = originalZone
})

const next = (text: string, after: string) => nextCronTime(parseCron(text)!, new Date(after))?.toISOString() ?? null

describe('parseCron', () => {
  it.each(['* * * * *', '*/15 9-17 * * 1-5', '0,30 0 1,15 * *', ' 5  4 * * 7 ', '10-50/20 * * * *'])('takes %j', (text) => {
    expect(parseCron(text)).not.toBeNull()
  })

  it.each([
    '', '* * * *', '* * * * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8',
    '5-1 * * * *', '*/0 * * * *', '5/10 * * * *', '1,,2 * * * *', '-1 * * * *', '@daily', '0 9 * * MON',
  ])('refuses %j', (text) => {
    expect(parseCron(text)).toBeNull()
  })

  it('expands steps, ranges and lists', () => {
    expect([...parseCron('10-50/20,3 * * * *')!.minutes].sort((a, b) => a - b)).toEqual([3, 10, 30, 50])
  })
})

describe('matchesCron', () => {
  const matches = (text: string, local: string) => matchesCron(parseCron(text)!, new Date(local))

  it('takes 0 and 7 as Sunday', () => {
    expect(matches('0 9 * * 0', '2026-12-27T09:00')).toBe(true)
    expect(matches('0 9 * * 7', '2026-12-27T09:00')).toBe(true)
    expect(matches('0 9 * * 7', '2026-12-28T09:00')).toBe(false)
  })

  it('needs only one day field when both are set, and both when one is a star', () => {
    expect(matches('0 9 1 * 1', '2026-12-01T09:00')).toBe(true) // the first, a Tuesday
    expect(matches('0 9 1 * 1', '2026-12-07T09:00')).toBe(true) // a Monday
    expect(matches('0 9 1 * 1', '2026-12-08T09:00')).toBe(false)
    expect(matches('0 9 * * 1', '2026-12-01T09:00')).toBe(false)
  })
})

describe('nextCronTime', () => {
  it('is after the present minute', () => {
    expect(next('0 9 * * *', '2026-12-24T09:00:30-08:00')).toBe('2026-12-25T17:00:00.000Z')
    expect(next('* * * * *', '2026-12-24T09:00:30-08:00')).toBe('2026-12-24T17:01:00.000Z')
  })

  it('goes to the next weekday, month and leap year', () => {
    expect(next('0 9 * * 1-5', '2026-12-25T10:00-08:00')).toBe('2026-12-28T17:00:00.000Z')
    expect(next('0 0 29 2 *', '2026-12-24T00:00-08:00')).toBe('2028-02-29T08:00:00.000Z')
  })

  it('is null for a day that never comes', () => {
    expect(next('0 0 30 2 *', '2026-12-24T00:00-08:00')).toBeNull()
  })

  it('skips a time that a clock change removes', () => {
    expect(next('30 2 * * *', '2027-03-13T12:00-08:00')).toBe('2027-03-15T09:30:00.000Z')
  })

  it('gives a time that a clock change repeats two times', () => {
    expect(next('30 1 * * *', '2027-11-07T00:00-07:00')).toBe('2027-11-07T08:30:00.000Z')
    expect(next('30 1 * * *', '2027-11-07T08:30:00Z')).toBe('2027-11-07T09:30:00.000Z')
  })
})
