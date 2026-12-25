import { rmSync } from 'node:fs'
import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { dueTime, lookedUntil, readSchedules, schedulerLookFile, schedulerTickFile } from 'yaco-cli/core/schedule'
import { runYacoJson } from './yaco-cli'
import { emitRefresh } from './notify'

const MINUTE_MS = 60_000
/** So that the timer is never early, in the minute before. */
const TICK_OFFSET_MS = 1_000
const RUN_DUE_TIMEOUT_MS = 10 * MINUTE_MS

let timer: NodeJS.Timeout | null = null

async function touchTickFile(): Promise<void> {
  const file = schedulerTickFile()
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  if (timer) await writeFile(file, '')
}

/** Each look takes all times since the last one that came to its end. So a pause, and a restart
 * during the starts, only make the next look longer. A run claims its minute: none starts twice. */
async function look(now: Date): Promise<void> {
  const since = await lookedUntil(now)
  if ((await readSchedules()).some((schedule) => dueTime(schedule, since, now))) await runDue(since, now)
  const file = schedulerLookFile()
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(file, '')
  await utimes(file, now, now)
}

async function runDue(since: Date, now: Date): Promise<void> {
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
  touchTickFile().catch((err) => console.error('[scheduler]', err))
  refreshTimeZone()
  look(new Date(now)).catch((err) => console.error('[scheduler]', err))
}

export function stopScheduler(): void {
  if (!timer) return
  clearTimeout(timer)
  timer = null
  rmSync(schedulerTickFile(), { force: true })
}
