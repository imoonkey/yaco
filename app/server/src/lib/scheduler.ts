/** The timer of the schedules. At each minute it reads the schedules, and when one is due
 *  `yaco schedule run --due` starts it: the rules of a run are in the CLI. */

import { rmSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isDue, readSchedules, schedulerTickFile } from 'yaco-cli/core/schedule'
import { runYacoJson } from './agent'
import { emitRefresh } from './notify'

const MINUTE_MS = 60_000
/** The timer fires this long after the minute starts, so it is never early. */
const TICK_OFFSET_MS = 1_000
/** The schedules of a minute start one after the other, and a start takes 10 s at most. */
const RUN_DUE_TIMEOUT_MS = 10 * MINUTE_MS

let timer: NodeJS.Timeout | null = null

/** Show the CLI that a server starts the runs. */
async function touchTickFile(): Promise<void> {
  const file = schedulerTickFile()
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  if (timer) await writeFile(file, '')
}

async function runDue(now: Date): Promise<void> {
  if (!(await readSchedules()).some((schedule) => isDue(schedule, now))) return
  try {
    await runYacoJson(['schedule', 'run', '--due', now.toISOString(), '--json'], RUN_DUE_TIMEOUT_MS, 'schedule run')
  } finally {
    emitRefresh('sessions')
  }
}

export function startScheduler(): void {
  const now = Date.now()
  timer = setTimeout(() => {
    startScheduler()
    runDue(new Date()).catch((err) => console.error('[scheduler]', err))
  }, MINUTE_MS - ((now - TICK_OFFSET_MS) % MINUTE_MS))
  timer.unref()
  touchTickFile().catch((err) => console.error('[scheduler]', err))
}

export function stopScheduler(): void {
  if (!timer) return
  clearTimeout(timer)
  timer = null
  rmSync(schedulerTickFile(), { force: true })
}
