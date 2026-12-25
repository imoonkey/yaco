import { useCallback } from 'react'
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

async function write(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: Partial<ScheduleInput>): Promise<void> {
  const res = await fetch(`${API}/schedules${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  await assertOk(res)
}

export const createSchedule = (input: ScheduleInput) => write('POST', '', input)
/** Send only what the user changed: an agent can change the other fields at the same time. */
export const updateSchedule = (id: string, changes: Partial<ScheduleInput>) => write('PATCH', `/${id}`, changes)
export const deleteSchedule = (id: string) => write('DELETE', `/${id}`)
export const runScheduleNow = (id: string) => write('POST', `/${id}/run`)

/** The server signals `sessions` when a schedule started, failed or was skipped. */
export function useSchedules() {
  const fetcher = useCallback(() => fetchJson<ScheduleList>('/schedules'), [])
  return usePolling(fetcher, 30_000, 'sessions')
}
