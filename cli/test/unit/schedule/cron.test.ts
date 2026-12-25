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
  it.each(['* * * * *', '*/15 9-17 * * 1-5', '0,30 0 1,15 * *', ' 5  4 * * 7 ', '10-50/20 * * * *', '2026-12-26 09:00', '2026-12-26T09:00'])('takes %j', (text) => {
    expect(parseCron(text)).not.toBeNull()
  })

  it.each([
    '', '* * * *', '* * * * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8',
    '5-1 * * * *', '*/0 * * * *', '5/10 * * * *', '1,,2 * * * *', '-1 * * * *', '@daily', '0 9 * * MON', '2026-12-26', '2026-12-26 24:00', '2026-13-01 09:00', '26-12-26 09:00',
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

  it('is one time for a date, and null after it', () => {
    expect(next('2026-12-26 09:00', '2026-12-24T09:00-08:00')).toBe('2026-12-26T17:00:00.000Z')
    expect(next('2026-12-26 09:00', '2026-12-26T09:00-08:00')).toBeNull()
    expect(next('2027-02-30 09:00', '2026-12-24T09:00-08:00')).toBeNull()
  })

  it('is null for a day that never comes', () => {
    expect(next('0 0 30 2 *', '2026-12-24T00:00-08:00')).toBeNull()
  })

  /** All times from `after` until `end`. */
  const times = (text: string, after: string, end: string) => {
    const found: string[] = []
    for (let time = next(text, after)!; time < new Date(end).toISOString(); time = next(text, time)!) found.push(time)
    return found
  }
  const spring = ['2027-03-13T12:00-08:00', '2027-03-15T12:00-07:00'] as const
  const fall = ['2027-11-06T12:00-07:00', '2027-11-08T12:00-08:00'] as const

  it('moves a time that a clock change removes forward by the change', () => {
    expect(times('30 2 * * *', ...spring)).toEqual(['2027-03-14T10:30:00.000Z', '2027-03-15T09:30:00.000Z'])
    expect(times('0 2,3 * * *', ...spring)).toEqual(['2027-03-14T10:00:00.000Z', '2027-03-15T09:00:00.000Z', '2027-03-15T10:00:00.000Z'])
  })

  it('gives a time that a clock change repeats one time', () => {
    expect(times('30 1 * * *', ...fall)).toEqual(['2027-11-07T08:30:00.000Z', '2027-11-08T09:30:00.000Z'])
  })

  it('keeps the interval of an hourly time over a clock change', () => {
    expect(times('30 * * * *', '2027-11-07T00:00-07:00', '2027-11-07T03:00-08:00')).toEqual(
      ['07', '08', '09', '10'].map((hour) => `2027-11-07T${hour}:30:00.000Z`))
    expect(times('30 */1 * * *', '2027-03-14T01:00-08:00', '2027-03-14T04:00-07:00')).toEqual(
      ['09', '10'].map((hour) => `2027-03-14T${hour}:30:00.000Z`))
  })
})
