/** The schedules of the user: `${YACO_HOME}/schedules.json`, one private file. A change
 *  reads it again, and a file that cannot be read is an error, never an empty list. */

import { randomUUID } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { providerCatalog } from 'yaco-cli/core/agent'
import { schedulesFile } from 'yaco-cli/core/paths'
import { nextCronTime, parseCron } from './cron'
import { loadProjects } from './projects'

export interface ScheduleInput {
  name: string
  project: string
  provider: string
  prompt: string
  /** Five cron fields, in the time zone of this computer. */
  cron: string
  enabled: boolean
}

export interface Schedule extends ScheduleInput {
  id: string
}

/** The start of the session name, so it has the characters that the CLI permits. */
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/
/** The prompt is an argument of one tmux command, and tmux refuses one near 16 KB. */
const PROMPT_MAX_QUOTED_BYTES = 8 * 1024
/** `'` becomes `'\''` in that command. */
const EXTRA_BYTES_PER_QUOTE = 3

function quotedBytes(prompt: string): number {
  return Buffer.byteLength(prompt) + EXTRA_BYTES_PER_QUOTE * (prompt.split("'").length - 1)
}

/** The schedule in `body`, or the reason why it is not one. */
export async function parseScheduleInput(body: unknown): Promise<ScheduleInput | string> {
  const { name, project, provider, prompt, cron, enabled } = (body ?? {}) as Record<string, unknown>
  if (typeof name !== 'string' || !NAME.test(name)) {
    return 'the name must have 1 to 40 letters, digits, "-" or "_", and start with a letter or a digit'
  }
  if (typeof enabled !== 'boolean') return 'enabled must be true or false'
  if (typeof project !== 'string') return 'project required'
  // A schedule of a removed project can still be turned off.
  if (enabled && !(await loadProjects()).some((p) => p.name === project)) return `project "${project}" not found`
  if (typeof provider !== 'string' || !providerCatalog().some((p) => p.id === provider)) return 'unknown agent provider'
  if (typeof prompt !== 'string' || !prompt.trim()) return 'the prompt is empty'
  if (prompt.startsWith('-')) return 'the prompt must not start with "-": the agent reads that as an option'
  if (prompt.includes('\0')) return 'the prompt has a NUL character'
  if (quotedBytes(prompt) > PROMPT_MAX_QUOTED_BYTES) {
    return 'the prompt is too long: the limit is 8 KB, and a single quote counts as 4 bytes'
  }
  const parsed = typeof cron === 'string' ? parseCron(cron) : null
  if (!parsed) return 'the time is not a cron text with 5 fields'
  if (!nextCronTime(parsed, new Date())) return 'this time never comes'
  return { name, project, provider, prompt, cron: (cron as string).trim(), enabled }
}

export async function readSchedules(): Promise<Schedule[]> {
  const file = schedulesFile()
  let raw: string
  try {
    raw = await readFile(file, 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  let parsed: unknown = null
  try { parsed = JSON.parse(raw) } catch { /* reported below */ }
  if (!Array.isArray(parsed)) throw new Error(`${file} is not a valid schedule file`)
  return parsed as Schedule[]
}

/** Replace a file in one step, so that a reader never sees a part of it. */
export async function writePrivateJson(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.${randomUUID()}.tmp`
  await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' })
  await rename(tmp, file)
}

let queue: Promise<unknown> = Promise.resolve()

/** One change at a time: each one reads the file, then writes it. */
function change(edit: (schedules: Schedule[]) => Schedule[]): Promise<void> {
  const result = queue.then(async () => writePrivateJson(schedulesFile(), edit(await readSchedules())))
  queue = result.catch(() => {})
  return result
}

export async function addSchedule(input: ScheduleInput): Promise<Schedule> {
  const schedule = { id: randomUUID(), ...input }
  await change((schedules) => [...schedules, schedule])
  return schedule
}

export function replaceSchedule(schedule: Schedule): Promise<void> {
  return change((schedules) => schedules.map((s) => (s.id === schedule.id ? schedule : s)))
}

export function removeSchedule(id: string): Promise<void> {
  return change((schedules) => schedules.filter((s) => s.id !== id))
}
