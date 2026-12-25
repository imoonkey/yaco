import { describe, expect, it, vi } from 'vitest'
import { choosePreset, fromCron, toCron } from '../schedulePresets'

describe('schedule presets', () => {
  it.each([
    ['5 * * * *', 'hourly'],
    ['0 9 * * *', 'daily'],
    ['30 14 * * 1-5', 'weekdays'],
    ['0 2 * * 4', 'weekly'],
    ['0 2 * * 0', 'weekly'],
    ['2027-01-31 09:05', 'once'],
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

  it('goes from a date to a weekly time and back', () => {
    const once = fromCron('2027-01-31 14:05')
    expect(toCron({ ...once, preset: 'weekdays' })).toBe('5 14 * * 1-5')
    expect(toCron({ ...fromCron('5 14 * * 4'), date: '2027-01-31', preset: 'once' })).toBe('2027-01-31 14:05')
  })

  it('proposes tomorrow as the date', () => {
    vi.useFakeTimers({ now: new Date('2026-12-31T23:30') })
    expect(fromCron('0 9 * * *').date).toBe('2027-01-01')
    vi.useRealTimers()
  })

  it('keeps the time from one preset to the next', () => {
    expect(toCron({ ...fromCron('30 14 * * *'), preset: 'weekly', weekday: 6 })).toBe('30 14 * * 6')
  })

  it('starts the custom field with the present times', () => {
    expect(fromCron('30 14 * * *').cron).toBe('30 14 * * *')
  })
})

describe('choosePreset', () => {
  it('starts the custom text with the times of the last preset', () => {
    expect(choosePreset(fromCron('30 14 * * 4'), 'custom')).toMatchObject({ preset: 'custom', cron: '30 14 * * 4' })
  })

  it.each([['', '09:00', '0 9 * * *'], ['14:', '14:00', '0 14 * * *'], ['14:5', '14:05', '5 14 * * *']])(
    'takes the time %j, which the user still edits', (time, whole, cron) => {
      expect(choosePreset({ ...fromCron('30 14 * * *'), time }, 'custom')).toMatchObject({ time: whole, cron })
    })
})
