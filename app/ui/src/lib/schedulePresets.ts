export const PRESETS = ['once', 'hourly', 'daily', 'weekdays', 'weekly', 'custom'] as const
export type Preset = (typeof PRESETS)[number]

export const PRESET_LABELS: Record<Preset, string> = {
  once: 'Once', hourly: 'Hourly', daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly', custom: 'Custom',
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export interface When {
  preset: Preset
  /** `YYYY-MM-DD` */
  date: string
  time: string
  weekday: number
  cron: string
}

export const DEFAULT_CRON = '0 9 * * *'
const DEFAULT_TIME = '09:00'

function tomorrow(): string {
  const day = new Date()
  day.setDate(day.getDate() + 1)
  return day.toLocaleDateString('sv')
}

export function toCron({ preset, date, time, weekday, cron }: When): string {
  const [hour, minute] = time.split(':').map(Number)
  switch (preset) {
    case 'once': return `${date} ${time}`
    case 'hourly': return `${minute} * * * *`
    case 'daily': return `${minute} ${hour} * * *`
    case 'weekdays': return `${minute} ${hour} * * 1-5`
    case 'weekly': return `${minute} ${hour} * * ${weekday}`
    case 'custom': return cron.trim()
  }
}

/** The time can be empty, or have one digit for the minute, while the user edits it. */
export function choosePreset(when: When, preset: Preset): When {
  const [hour, minute] = (when.time || DEFAULT_TIME).split(':')
  const next = { ...when, time: `${hour}:${minute.padStart(2, '0')}` }
  return { ...next, preset, cron: toCron(next) }
}

const ONE_TIME = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d)$/
const SIMPLE_CRON = /^(\d{1,2}) (\d{1,2}|\*) \* \* (\*|1-5|[0-6])$/

function presetOf(hour: string, weekday: string): Preset {
  if (hour === '*') return weekday === '*' ? 'hourly' : 'custom'
  if (weekday === '*') return 'daily'
  return weekday === '1-5' ? 'weekdays' : 'weekly'
}

export function fromCron(cron: string): When {
  const [, date, time] = ONE_TIME.exec(cron) ?? []
  if (date && time) return { preset: 'once', date, time, weekday: 1, cron }
  const [, minute = '0', hour = '9', weekday = ''] = SIMPLE_CRON.exec(cron) ?? []
  return {
    preset: weekday ? presetOf(hour, weekday) : 'custom',
    date: tomorrow(),
    time: `${(hour === '*' ? '9' : hour).padStart(2, '0')}:${minute.padStart(2, '0')}`,
    weekday: /^[0-6]$/.test(weekday) ? Number(weekday) : 1,
    cron,
  }
}
