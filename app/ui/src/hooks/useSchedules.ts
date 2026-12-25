import { assertOk } from '../lib/apiError'
import { API, fetchJson, usePolling } from './useApi'

export interface ScheduleInput {
  name: string
  project: string
  provider: string
  prompt: string
  cron: string
  session: 'new' | 'same'
  enabled: boolean
}

export interface ScheduleRun {
  at: string
  project?: string
  session?: string
  error?: string
  newBecause?: string
  dueAt?: string
  skippedAt?: string
  skipReason?: string
}

export interface Schedule extends ScheduleInput {
  id: string
  nextRun: string | null
  lastRun: ScheduleRun | null
  /** The newest first. */
  earlierRuns: ScheduleRun[]
}

/** `timeZone` is the zone of the server, and all schedule times are in it. */
export interface ScheduleList {
  timeZone: string
  schedules: Schedule[]
}

const UPDATE_LIMIT_MS = 30_000
const READ_LIMIT_MS = 10_000

let updates: Promise<unknown> = Promise.resolve()

async function write(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: Partial<ScheduleInput>, signal?: AbortSignal): Promise<void> {
  const res = await fetch(`${API}/schedules${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    signal,
  })
  await assertOk(res)
}

export const createSchedule = (input: ScheduleInput) => write('POST', '', input)
/** Send only what the user changed: an agent can change the other fields at the same time. */
export function updateSchedule(id: string, changes: Partial<ScheduleInput>): Promise<void> {
  const update = write('PATCH', `/${id}`, changes, AbortSignal.timeout(UPDATE_LIMIT_MS))
  updates = Promise.allSettled([updates, update])
  return update
}
export const deleteSchedule = (id: string) => write('DELETE', `/${id}`)
export const runScheduleNow = (id: string) => write('POST', `/${id}/run`)

const readSchedules = (signal: AbortSignal) => fetchJson<ScheduleList>('/schedules', signal)

/** With all updates of this page, also one of a dialog that is closed. */
export async function readSchedule(id: string): Promise<Schedule> {
  await updates
  const { schedules } = await readSchedules(AbortSignal.timeout(READ_LIMIT_MS))
  const schedule = schedules.find((s) => s.id === id)
  if (!schedule) throw new Error('It was deleted')
  return schedule
}

/** The server signals `sessions` when a schedule started, failed or was skipped. */
export function useSchedules() {
  return usePolling(readSchedules, 30_000, 'sessions')
}
