/** Schedules with a fake clock and a fake start: no provider runs here. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSessionState } from '../agent'

const fake = vi.hoisted(() => ({
  states: [] as Partial<AgentSessionState>[],
  start: vi.fn(),
}))
vi.mock('../agent', () => ({ startAgentSession: fake.start, readStateFiles: async () => fake.states }))
vi.mock('../session-state', () => ({
  readSessionState: async (handle: string) => fake.states.find((s) => s.handle === handle) ?? null,
}))

import { listSchedules, runDue, runSchedule, startScheduler, stopScheduler } from '../scheduler'
import { addSchedule, replaceSchedule, type ScheduleInput } from '../schedules'

const originalHome = process.env.YACO_HOME
let home: string
beforeAll(() => { home = mkdtempSync(join(tmpdir(), 'yaco-scheduler-')) })
afterAll(() => {
  if (originalHome === undefined) delete process.env.YACO_HOME
  else process.env.YACO_HOME = originalHome
  rmSync(home, { recursive: true, force: true })
})

beforeEach(() => {
  process.env.YACO_HOME = mkdtempSync(join(home, 'case-'))
  writeFileSync(join(process.env.YACO_HOME, 'projects.json'), JSON.stringify([{ id: 'demo', path: '/demo' }]))
  fake.states = []
  fake.start.mockReset().mockImplementation(async (_provider: string, handle: string) => {
    fake.states.push({ handle, createdAt: `created-${handle}`, status: 'processing' })
    return { handle, sessionId: '' }
  })
})
afterEach(() => { stopScheduler(); vi.useRealTimers() })

const NINE = new Date('2026-12-24T09:00:01')
const TEN = new Date('2026-12-24T10:00:01')
const entry = (over: Partial<ScheduleInput> = {}) =>
  addSchedule({ name: 'triage', project: 'demo', provider: 'claude', prompt: 'look', cron: '0 * * * *', enabled: true, ...over })
const lastRun = async (now = TEN) => (await listSchedules(now))[0].lastRun

describe('runDue', () => {
  it('starts a session that is due, in its project', async () => {
    await entry()
    await runDue(NINE)
    expect(fake.start.mock.calls).toEqual([['claude', 'triage-1224-0900', '/demo', 'look']])
    expect(await lastRun()).toMatchObject({ at: new Date('2026-12-24T09:00').toISOString(), project: 'demo', session: 'triage-1224-0900' })
  })

  it('starts nothing that is off or not due', async () => {
    await entry({ enabled: false })
    await entry({ cron: '30 * * * *' })
    await runDue(NINE)
    expect(fake.start).not.toHaveBeenCalled()
    expect((await listSchedules(NINE)).map((s) => s.nextRun)).toEqual([null, new Date('2026-12-24T09:30').toISOString()])
  })

  it.each(['starting', 'processing', 'blocked'] as const)('skips while the last run is %s, and says so', async (status) => {
    await entry()
    await runDue(NINE)
    fake.states[0].status = status
    await runDue(TEN)
    expect(fake.start).toHaveBeenCalledTimes(1)
    expect(await lastRun()).toMatchObject({ session: 'triage-1224-0900', skippedAt: TEN.toISOString() })
  })

  it('starts again when the last run is idle, and keeps only the new run', async () => {
    const { id } = await entry()
    await runDue(NINE)
    fake.states[0].status = 'idle'
    await runDue(TEN)
    expect(fake.start).toHaveBeenCalledTimes(2)
    expect(readdirSync(join(process.env.YACO_HOME!, 'schedule-runs', id))).toHaveLength(1)
  })

  it('knows the last session by its new name', async () => {
    await entry()
    await runDue(NINE)
    fake.states[0].handle = 'renamed'
    await runDue(TEN)
    expect(fake.start).toHaveBeenCalledTimes(1)
    expect((await lastRun())?.session).toBe('renamed')
  })

  it('has no link to a session that is closed', async () => {
    await entry()
    await runDue(NINE)
    fake.states = []
    const run = await lastRun()
    expect(run?.session).toBeUndefined()
    expect(run?.error).toBeUndefined()
  })

  it('keeps the error of a start, does not retry, and goes on with the next schedule', async () => {
    await entry()
    await entry({ name: 'other' })
    fake.start.mockRejectedValueOnce(new Error('claude not found'))
    await runDue(NINE)
    await runDue(NINE)
    expect(fake.start).toHaveBeenCalledTimes(2)
    const views = await listSchedules(NINE)
    expect(views[0].lastRun?.error).toBe('claude not found')
    expect(views[1].lastRun?.session).toBe('other-1224-0900')
  })

  it('gives an error when the project is gone', async () => {
    await entry({ project: 'gone' })
    await runDue(NINE)
    expect(fake.start).not.toHaveBeenCalled()
    expect((await lastRun())?.error).toBe('project "gone" not found')
  })

  it('starts one session when two servers have the same minute', async () => {
    await entry()
    vi.resetModules()
    const second = await import('../scheduler')
    expect(second.runDue).not.toBe(runDue)
    await Promise.all([runDue(NINE), second.runDue(NINE), runDue(NINE), second.runDue(NINE)])
    expect(fake.start).toHaveBeenCalledTimes(1)
  })

  it('does not repeat a run whose server stopped during the start', async () => {
    const { id } = await entry()
    const dir = join(process.env.YACO_HOME!, 'schedule-runs', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${Math.floor(NINE.getTime() / 60_000)}.json`), '')
    await runDue(NINE)
    expect(fake.start).not.toHaveBeenCalled()
    expect((await lastRun(NINE))?.error).toBeUndefined()
    expect((await lastRun(TEN))?.error).toBe('The server stopped during the start')
  })
})

describe('runSchedule', () => {
  it('runs a schedule that is off, one time in a minute', async () => {
    const schedule = await entry({ enabled: false })
    await runSchedule(schedule, NINE)
    fake.states[0].status = 'idle'
    await expect(runSchedule(schedule, NINE)).rejects.toThrow('already started in this minute')
    expect(fake.start).toHaveBeenCalledTimes(1)
  })
})

describe('the timer', () => {
  it('runs each minute and does not make up a missed time', async () => {
    const schedule = await entry({ cron: '0 9 * * *' })
    vi.useFakeTimers({ now: new Date('2026-12-24T09:00:30'), toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    startScheduler() // After 09:00:01, so the run of today is lost.
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(fake.start).not.toHaveBeenCalled()
    await replaceSchedule({ ...schedule, cron: '7 9 * * *' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fake.start).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60_000)
    vi.useRealTimers()
    await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(1))
    expect(fake.start.mock.calls[0][1]).toBe('triage-1224-0907')
  })
})

describe('the file', () => {
  it('is private, and one that cannot be read is an error that stays as it is', async () => {
    await entry()
    const file = join(process.env.YACO_HOME!, 'schedules.json')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    writeFileSync(file, '{broken')
    await expect(entry()).rejects.toThrow('not a valid schedule file')
    expect(readFileSync(file, 'utf-8')).toBe('{broken')
  })

  it('keeps all changes that come at the same time', async () => {
    await Promise.all(['a', 'b', 'c', 'd'].map((name) => entry({ name })))
    expect((await listSchedules(NINE)).map((s) => s.name)).toEqual(['a', 'b', 'c', 'd'])
  })
})
