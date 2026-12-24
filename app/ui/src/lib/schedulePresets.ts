// The presets of the schedule form. The server knows only the cron text, so a preset is a
// way to write one, and a text that fits a preset opens as that preset.

export const PRESETS = ['hourly', 'daily', 'weekdays', 'weekly', 'custom'] as const
export type Preset = (typeof PRESETS)[number]

export const PRESET_LABELS: Record<Preset, string> = {
  hourly: 'Hourly', daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly', custom: 'Custom',
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export interface When {
  preset: Preset
  /** `HH:MM`. Hourly uses only the minute. */
  time: string
  /** 0 is Sunday. Only for weekly. */
  weekday: number
  /** The text of the custom field. */
  cron: string
}

export const DEFAULT_CRON = '0 9 * * *'
const DEFAULT_TIME = '09:00'

export function toCron({ preset, time, weekday, cron }: When): string {
  const [hour, minute] = time.split(':').map(Number)
  switch (preset) {
    case 'hourly': return `${minute} * * * *`
    case 'daily': return `${minute} ${hour} * * *`
    case 'weekdays': return `${minute} ${hour} * * 1-5`
    case 'weekly': return `${minute} ${hour} * * ${weekday}`
    case 'custom': return cron.trim()
  }
}

/** `when` with another preset. A custom text starts from the times of the last preset. The
 *  time can be empty, or have one digit for the minute, while the user edits it. */
export function choosePreset(when: When, preset: Preset): When {
  const [hour, minute] = (when.time || DEFAULT_TIME).split(':')
  const next = { ...when, time: `${hour}:${minute.padStart(2, '0')}` }
  return { ...next, preset, cron: toCron(next) }
}

const SIMPLE_CRON = /^(\d{1,2}) (\d{1,2}|\*) \* \* (\*|1-5|[0-6])$/

function presetOf(hour: string, weekday: string): Preset {
  if (hour === '*') return weekday === '*' ? 'hourly' : 'custom'
  if (weekday === '*') return 'daily'
  return weekday === '1-5' ? 'weekdays' : 'weekly'
}

export function fromCron(cron: string): When {
  const [, minute = '0', hour = '9', weekday = ''] = SIMPLE_CRON.exec(cron) ?? []
  return {
    preset: weekday ? presetOf(hour, weekday) : 'custom',
    time: `${(hour === '*' ? '9' : hour).padStart(2, '0')}:${minute.padStart(2, '0')}`,
    weekday: /^[0-6]$/.test(weekday) ? Number(weekday) : 1,
    cron,
  }
}
