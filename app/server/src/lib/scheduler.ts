import { mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { dueTime, lookedUntil, readSchedules, schedulerTickFile } from 'yaco-cli/core/schedule'
import { runYacoJson } from './yaco-cli'
import { emitRefresh } from './notify'

const MINUTE_MS = 60_000
/** So that the timer is never early, in the minute before. */
const TICK_OFFSET_MS = 1_000
const RUN_DUE_TIMEOUT_MS = 10 * MINUTE_MS

let timer: NodeJS.Timeout | null = null

function writeTick(lookedAt: Date, text = ''): void {
  const file = schedulerTickFile()
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, text)
  utimesSync(file, lookedAt, lookedAt)
}

/** Each look takes all times since the one before it, so a pause of the server or of the computer
 * is only a longer minute. */
async function runDue(now: Date): Promise<void> {
  const since = await lookedUntil(now)
  if (!timer) return
  writeTick(now)
  if (!(await readSchedules()).some((schedule) => dueTime(schedule, since, now))) return
  try {
    await runYacoJson(['schedule', 'run', '--due', now.toISOString(), '--since', since.toISOString(), '--json'], RUN_DUE_TIMEOUT_MS)
  } finally {
    emitRefresh('sessions')
  }
}

/** Node keeps the time zone that it read first. This write makes it read the zone of the computer
 * again. */
function refreshTimeZone(): void {
  if (process.env.TZ === undefined) delete process.env.TZ
}

export function startScheduler(): void {
  const now = Date.now()
  timer = setTimeout(startScheduler, MINUTE_MS - ((now - TICK_OFFSET_MS) % MINUTE_MS))
  timer.unref()
  refreshTimeZone()
  runDue(new Date(now)).catch((err) => console.error('[scheduler]', err))
}

export function stopScheduler(): void {
  if (!timer) return
  clearTimeout(timer)
  timer = null
  const tick = statSync(schedulerTickFile(), { throwIfNoEntry: false })
  if (tick) writeTick(tick.mtime, 'stopped')
}
