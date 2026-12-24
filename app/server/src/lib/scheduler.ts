/** Starts the sessions of the schedules at their times.
 *
 *  `${YACO_HOME}/schedule-runs/<id>/<epoch minute>.json` is the last run of a schedule.
 *  Its creation is the claim of that minute: only one process can create a file, so two
 *  servers, or a restart in the same minute, start one session. A missed time is lost. */

import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { scheduleRunsDir } from 'yaco-cli/core/paths'
import { readStateFiles, startAgentSession, type AgentSessionState } from './agent'
import { matchesCron, nextCronTime, parseCron } from './cron'
import { emitRefresh } from './notify'
import { loadProjects } from './projects'
import { readSchedules, writePrivateJson, type Schedule } from './schedules'
import { readSessionState } from './session-state'

const MINUTE_MS = 60_000
/** The timer fires this long after the minute starts, so it is never early. */
const TICK_OFFSET_MS = 1_000
/** A run that has no result this long after its minute has lost its server. */
const START_LIMIT_MS = 2 * MINUTE_MS
const AT_WORK = new Set<AgentSessionState['status']>(['starting', 'processing', 'blocked'])

/** What the claim file holds. It is empty until the start has a result. */
interface RunResult {
  project?: string
  session?: string
  /** Identifies the session after a rename. */
  createdAt?: string
  error?: string
  /** The last time that was skipped because this run was still at work. */
  skippedAt?: string
}

interface Run extends RunResult {
  minute: number
}

export interface ScheduleView extends Schedule {
  nextRun: string | null
  lastRun: {
    at: string
    project?: string
    /** The present name of the session; absent when it is closed. */
    session?: string
    error?: string
    skippedAt?: string
  } | null
}

/** A run that did not start, and is not an error: `isBusy` when the last one still works. */
export class RunRefused extends Error {
  readonly isBusy: boolean

  constructor(message: string, isBusy: boolean) {
    super(message)
    this.isBusy = isBusy
  }
}

const runsDir = (id: string) => join(scheduleRunsDir(), id)
const runFile = (id: string, minute: number) => join(runsDir(id), `${minute}.json`)
const minuteOf = (date: Date) => Math.floor(date.getTime() / MINUTE_MS)

async function runMinutes(id: string): Promise<number[]> {
  try {
    return (await readdir(runsDir(id))).flatMap((file) => /^(\d+)\.json$/.exec(file)?.[1] ?? []).map(Number)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
}

async function readLastRun(id: string): Promise<Run | null> {
  const minutes = await runMinutes(id)
  if (minutes.length === 0) return null
  const minute = Math.max(...minutes)
  const raw = await readFile(runFile(id, minute), 'utf-8')
  return { ...(raw ? JSON.parse(raw) as RunResult : {}), minute }
}

const hasResult = (run: Run) => run.session !== undefined || run.error !== undefined
const isStarting = (run: Run, now: Date) => !hasResult(run) && now.getTime() - run.minute * MINUTE_MS < START_LIMIT_MS
const sessionOf = (run: Run, sessions: AgentSessionState[]) =>
  run.createdAt === undefined ? undefined : sessions.find((s) => s.createdAt === run.createdAt)

async function claim(id: string, minute: number): Promise<void> {
  await mkdir(runsDir(id), { recursive: true, mode: 0o700 })
  try {
    await writeFile(runFile(id, minute), '', { mode: 0o600, flag: 'wx' })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new RunRefused('it already started in this minute', false)
    throw err
  }
  const others = (await runMinutes(id)).filter((other) => other !== minute)
  await Promise.all(others.map((other) => rm(runFile(id, other), { force: true })))
}

async function startSession(schedule: Schedule, now: Date): Promise<RunResult> {
  const project = (await loadProjects()).find((p) => p.name === schedule.project)
  if (!project) return { error: `project "${schedule.project}" not found` }
  const two = (value: number) => String(value).padStart(2, '0')
  const stamp = `${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}`
  try {
    const { handle } = await startAgentSession(schedule.provider, `${schedule.name}-${stamp}`, project.path, schedule.prompt)
    return { project: project.name, session: handle, createdAt: (await readSessionState(handle))?.createdAt }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}

/** Start `schedule` now. Throws `RunRefused` when its last run still works, or when it
 *  started in this minute. A start that fails is a run with an error. */
export async function runSchedule(schedule: Schedule, now: Date): Promise<void> {
  const { id } = schedule
  const last = await readLastRun(id)
  if (last?.minute === minuteOf(now)) throw new RunRefused('it already started in this minute', false)
  if (last) {
    const session = sessionOf(last, await readStateFiles())
    if (isStarting(last, now) || (session && AT_WORK.has(session.status))) {
      throw new RunRefused('the last run still works', true)
    }
  }
  await claim(id, minuteOf(now))
  await writePrivateJson(runFile(id, minuteOf(now)), await startSession(schedule, now))
  emitRefresh('sessions')
}

async function noteSkip(id: string, now: Date): Promise<void> {
  const last = await readLastRun(id)
  if (!last || !hasResult(last)) return
  const { minute, ...result } = last
  await writePrivateJson(runFile(id, minute), { ...result, skippedAt: now.toISOString() })
  emitRefresh('sessions')
}

/** Start each schedule that is on and has the minute of `now` as a time. */
export async function runDue(now: Date): Promise<void> {
  for (const schedule of await readSchedules()) {
    const cron = parseCron(schedule.cron)
    if (!schedule.enabled || !cron || !matchesCron(cron, now)) continue
    try {
      await runSchedule(schedule, now)
    } catch (err) {
      if (!(err instanceof RunRefused)) console.error(`[scheduler] ${schedule.name}:`, err)
      else if (err.isBusy) await noteSkip(schedule.id, now)
    }
  }
}

export function forgetRuns(id: string): Promise<void> {
  return rm(runsDir(id), { recursive: true, force: true })
}

export async function listSchedules(now: Date): Promise<ScheduleView[]> {
  const [schedules, sessions] = await Promise.all([readSchedules(), readStateFiles()])
  return Promise.all(schedules.map(async (schedule) => {
    const cron = schedule.enabled ? parseCron(schedule.cron) : null
    const last = await readLastRun(schedule.id)
    const isLost = last && !hasResult(last) && !isStarting(last, now)
    return {
      ...schedule,
      nextRun: (cron && nextCronTime(cron, now)?.toISOString()) ?? null,
      lastRun: last && {
        at: new Date(last.minute * MINUTE_MS).toISOString(),
        project: last.project,
        session: sessionOf(last, sessions)?.handle,
        error: isLost ? 'The server stopped during the start' : last.error,
        skippedAt: last.skippedAt,
      },
    }
  }))
}

let timer: NodeJS.Timeout | null = null

export function startScheduler(): void {
  const now = Date.now()
  timer = setTimeout(() => {
    startScheduler()
    runDue(new Date()).catch((err) => console.error('[scheduler]', err))
  }, MINUTE_MS - ((now - TICK_OFFSET_MS) % MINUTE_MS))
  timer.unref()
}

export function stopScheduler(): void {
  if (timer) clearTimeout(timer)
  timer = null
}
