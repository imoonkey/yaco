import { describe, expect, it } from 'vitest'
import { fromCron, toCron } from '../schedulePresets'

describe('schedule presets', () => {
  it.each([
    ['5 * * * *', 'hourly'],
    ['0 9 * * *', 'daily'],
    ['30 14 * * 1-5', 'weekdays'],
    ['0 2 * * 4', 'weekly'],
    ['0 2 * * 0', 'weekly'],
    ['*/15 * * * *', 'custom'],
    ['0 9 1 * *', 'custom'],
    ['0 * * * 1', 'custom'],
    ['0 9 * * 1,3', 'custom'],
  ])('%s opens as %s and is saved without a change', (cron, preset) => {
    const when = fromCron(cron)
    expect(when.preset).toBe(preset)
    expect(toCron(when)).toBe(cron)
  })

  it('reads the time and the weekday', () => {
    expect(fromCron('5 14 * * 4')).toMatchObject({ time: '14:05', weekday: 4 })
  })

  it('keeps the time from one preset to the next', () => {
    expect(toCron({ ...fromCron('30 14 * * *'), preset: 'weekly', weekday: 6 })).toBe('30 14 * * 6')
  })

  it('starts the custom field with the present times', () => {
    expect(fromCron('30 14 * * *').cron).toBe('30 14 * * *')
  })
})
