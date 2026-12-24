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
