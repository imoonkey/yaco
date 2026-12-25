/** Schedules with a fake clock and a fake start: no provider runs here. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

interface FakeState { handle: string; createdAt: string; status: string; idleReason?: string; userAt?: string }
const fake = vi.hoisted(() => ({ states: [] as FakeState[], start: vi.fn(), inUse: new Set<string>() }))
vi.mock('../../../src/lib/core/schedule/close.ts', () => ({
  isInUse: async ({ handle }: FakeState) => fake.inUse.has(handle),
  closeSession: async (handle: string) => { fake.states = fake.states.filter((s) => s.handle !== handle) },
}))
vi.mock('../../../src/lib/core/schedule/start.ts', () => ({ startSession: fake.start }))
vi.mock('../../../src/lib/core/agent/session-state.ts', () => ({ readStates: () => fake.states }))

import { RunRefused, runDue as runDueSince, runSchedule } from '../../../src/lib/core/schedule/run.ts'
import type { Schedule, ScheduleInput } from '../../../src/lib/core/schedule/model.ts'
import { addSchedule, changeSchedule, removeSchedule } from '../../../src/lib/core/schedule/store.ts'
import { minuteOf, readScheduleList, type RunSession } from '../../../src/lib/core/schedule/view.ts'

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
  writeFileSync(join(process.env.YACO_HOME, 'projects.json'), JSON.stringify([{ id: 'demo', path: home }]))
  fake.states = []
  fake.inUse.clear()
  fake.start.mockReset().mockImplementation(async (_provider: string, handle: string) => {
    const state = { handle, createdAt: `created-${handle}`, status: 'processing' }
    fake.states.push(state)
    return { ...state }
  })
})

const NINE = new Date('2026-12-24T09:00:01')
const TEN = new Date('2026-12-24T10:00:01')
const entry = (over: Partial<ScheduleInput> = {}) =>
  addSchedule({ name: 'triage', project: 'demo', provider: 'claude', prompt: 'look', cron: '0 * * * *', enabled: true, ...over })
/** The scheduler looked the last time a minute ago. */
const runDue = (now: Date, since = new Date(now.getTime() - 60_000)) => runDueSince(since, now)
const listSchedules = async (now: Date) => (await readScheduleList(now, () => fake.states as RunSession[])).schedules
const lastRun = async (now = TEN) => (await listSchedules(now))[0]!.lastRun

describe('runDue', () => {
  it('starts a session that is due, in its project', async () => {
    await entry()
    await runDue(NINE)
    expect(fake.start.mock.calls).toEqual([['claude', 'triage-1224-0900', home, 'look']])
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
    fake.states[0]!.status = status
    await runDue(TEN)
    expect(fake.start).toHaveBeenCalledTimes(1)
    expect(await lastRun()).toMatchObject({ session: 'triage-1224-0900', skippedAt: TEN.toISOString() })
  })

  it('starts again when the last run is idle', async () => {
    await entry()
    await runDue(NINE)
    fake.states[0]!.status = 'idle'
    await runDue(TEN)
    expect(fake.start).toHaveBeenCalledTimes(2)
  })

  it('knows the last session by its new name', async () => {
    await entry()
    await runDue(NINE)
    fake.states[0]!.handle = 'renamed'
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
    expect(views[0]!.lastRun?.error).toBe('claude not found')
    expect(views[1]!.lastRun?.session).toBe('other-1224-0900')
  })

  it('gives an error when the project is gone', async () => {
    await entry()
    writeFileSync(join(process.env.YACO_HOME!, 'projects.json'), '[]')
    await runDue(NINE)
    expect(fake.start).not.toHaveBeenCalled()
    expect((await lastRun())?.error).toBe('project "demo" not found')
  })

  it('gives an error when the folder of the project is gone', async () => {
    writeFileSync(join(process.env.YACO_HOME!, 'projects.json'), JSON.stringify([{ id: 'demo', path: join(home, 'none') }]))
    await entry()
    await runDue(NINE)
    expect(fake.start).not.toHaveBeenCalled()
    expect((await lastRun())?.error).toContain('the folder of project "demo" is gone')
  })

  it('keeps the error of a project list that cannot be read', async () => {
    const { id } = await entry()
    writeFileSync(join(process.env.YACO_HOME!, 'projects.json'), '{')
    expect((await runSchedule(id, NINE)).error).toBeTruthy()
    expect((await lastRun())?.error).toBeTruthy()
  })

  it('starts one session when two processes have the same minute', async () => {
    await entry()
    vi.resetModules()
    const second = await import('../../../src/lib/core/schedule/run.ts')
    expect(second.runDue).not.toBe(runDueSince)
    const other = () => second.runDue(new Date(NINE.getTime() - 60_000), NINE)
    await Promise.all([runDue(NINE), other(), runDue(NINE), other()])
    expect(fake.start).toHaveBeenCalledTimes(1)
  })

  it('does not repeat a run whose process stopped during the start', async () => {
    const { id } = await entry()
    const dir = join(process.env.YACO_HOME!, 'schedule-runs', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${Math.floor(NINE.getTime() / 60_000)}.json`), '')
    await runDue(NINE)
    expect(fake.start).not.toHaveBeenCalled()
    expect((await lastRun(NINE))?.error).toBeUndefined()
    expect((await lastRun(TEN))?.error).toBe('The start was stopped before it had a result')
  })
})

describe('a time that nobody looked at', () => {
  const at = (time: string) => new Date(`2026-12-24T${time}`)

  it('starts one late run for all of them, and says for which time', async () => {
    await entry()
    await runDue(at('12:20:01'), at('08:30:01'))
    expect(fake.start.mock.calls.map((call) => call[1])).toEqual(['triage-1224-1220'])
    expect(await lastRun()).toMatchObject({ at: at('12:20').toISOString(), dueAt: at('12:00').toISOString() })
  })

  it('is over when a run started at it or after it', async () => {
    const { id } = await entry()
    await runSchedule(id, at('12:00:30'))
    fake.states[0]!.status = 'idle'
    await runDue(at('12:20:01'), at('11:30:01'))
    expect(fake.start).toHaveBeenCalledTimes(1)
  })

  it('is over when its run was skipped, also when the scheduler looks again', async () => {
    await entry()
    await runDue(at('09:00:01'))
    await runDue(at('10:00:01'))
    fake.states[0]!.status = 'idle'
    await runDue(at('10:01:01'), at('09:59:01'))
    expect(fake.start).toHaveBeenCalledTimes(1)
  })

  it('has no note when the run is in its minute', async () => {
    await entry()
    await runDue(NINE)
    expect((await lastRun())?.dueAt).toBeUndefined()
  })
})

describe('a time with a date', () => {
  it('runs one time, and then has no next time', async () => {
    vi.useFakeTimers({ now: NINE, toFake: ['Date'] })
    await entry({ cron: '2026-12-24 10:00' }).finally(() => vi.useRealTimers())
    expect((await listSchedules(NINE))[0]!.nextRun).toBe(new Date('2026-12-24T10:00').toISOString())
    await runDue(NINE)
    expect(fake.start).not.toHaveBeenCalled()
    await runDue(TEN)
    fake.states[0]!.status = 'idle'
    await runDue(new Date('2027-12-24T10:00:01'))
    expect(fake.start).toHaveBeenCalledTimes(1)
    expect((await listSchedules(TEN))[0]).toMatchObject({ enabled: true, nextRun: null, lastRun: { session: 'triage-1224-1000' } })
  })
})

describe('the sessions of old runs', () => {
  const handles = () => fake.states.map((s) => s.handle.slice(-4))
  const files = (id: string) => readdirSync(join(process.env.YACO_HOME!, 'schedule-runs', id))
  /** One run at each hour; each one is idle before the next. */
  const hours = async (id: string, from: number, to: number) => {
    for (let hour = from; hour <= to; hour++) {
      await runSchedule(id, new Date(2026, 11, 24, hour))
      fake.states.at(-1)!.status = 'idle'
    }
  }

  it('closes them, except the last three', async () => {
    const { id } = await entry()
    await hours(id, 1, 7)
    expect(handles()).toEqual(['0500', '0600', '0700'])
    expect(files(id)).toHaveLength(3)
  })

  it('leaves one that the user wrote to, for ever, and one in use until it is not', async () => {
    const { id } = await entry()
    await hours(id, 1, 2)
    fake.states[0]!.userAt = 'now'
    fake.inUse.add(fake.states[1]!.handle)
    await hours(id, 3, 6)
    expect(handles()).toEqual(['0100', '0200', '0400', '0500', '0600'])
    fake.inUse.clear()
    await hours(id, 7, 7)
    expect(handles()).toEqual(['0100', '0500', '0600', '0700'])
  })

  it('closes none for a run that does not start, and keeps one file of those', async () => {
    const { id } = await entry()
    await hours(id, 1, 3)
    fake.states[2]!.idleReason = 'limit'
    fake.start.mockRejectedValue(new Error('claude not found'))
    for (const hour of [4, 5, 6, 7]) await runSchedule(id, new Date(2026, 11, 24, hour))
    expect(handles()).toEqual(['0100', '0200', '0300'])
    expect(files(id)).toHaveLength(4)
  })

  it('closes one later that works at the time of the look', async () => {
    const { id } = await entry()
    await hours(id, 1, 3)
    fake.states[0]!.status = 'processing'
    await hours(id, 4, 4)
    expect(handles()).toEqual(['0100', '0200', '0300', '0400'])
    fake.states[0]!.status = 'idle'
    await hours(id, 5, 5)
    expect(handles()).toEqual(['0300', '0400', '0500'])
  })

  it('leaves one run that waits for the usage limit: each one goes on by itself after it', async () => {
    const { id } = await entry()
    await hours(id, 1, 1)
    fake.states[0]!.idleReason = 'limit'
    await hours(id, 2, 2)
    expect(handles()).toEqual(['0200'])
  })
})

describe('a change while an earlier schedule of the same minute starts', () => {
  const duringFirstStart = async (change: (second: Schedule) => Promise<unknown>) => {
    await entry({ name: 'first' })
    const second = await entry({ name: 'second' })
    const start = fake.start.getMockImplementation()!
    fake.start.mockImplementationOnce(async (...args) => {
      await change(second)
      return start(...args)
    })
    await runDue(NINE)
    return second
  }
  const names = () => fake.start.mock.calls.map((call) => call[1])

  it('does not start a schedule that is deleted, and leaves no run', async () => {
    const { id } = await duringFirstStart(({ id }) => removeSchedule(id))
    expect(names()).toEqual(['first-1224-0900'])
    expect(existsSync(join(process.env.YACO_HOME!, 'schedule-runs', id))).toBe(false)
  })

  it('does not start a schedule that is off or has another time', async () => {
    await duringFirstStart((s) => changeSchedule(s.id, { enabled: false }))
    expect(names()).toEqual(['first-1224-0900'])
    fake.start.mockClear()
    await duringFirstStart((s) => changeSchedule(s.id, { cron: '5 * * * *' }))
    expect(names()).not.toContain('second-1224-0900')
  })

  it('does not start one that has another time in the pause now', async () => {
    await entry({ name: 'first' })
    const { id } = await entry({ name: 'second', cron: '0 8 * * *' })
    const start = fake.start.getMockImplementation()!
    fake.start.mockImplementationOnce(async (...args) => { await changeSchedule(id, { cron: '0 7 * * *' }); return start(...args) })
    await runDue(NINE, new Date('2026-12-24T06:30'))
    expect(names()).toEqual(['first-1224-0900'])
  })

  it('starts the new prompt', async () => {
    await duringFirstStart((s) => changeSchedule(s.id, { prompt: 'new' }))
    expect(fake.start.mock.calls[1]![3]).toBe('new')
  })

  it('leaves no run of a schedule that is deleted during its own start', async () => {
    const { id } = await entry()
    const start = fake.start.getMockImplementation()!
    fake.start.mockImplementationOnce(async (...args) => { await removeSchedule(id); return start(...args) })
    await runSchedule(id, NINE)
    expect(existsSync(join(process.env.YACO_HOME!, 'schedule-runs', id))).toBe(false)
  })
})

describe('runSchedule', () => {
  it('runs a schedule that is off, one time in a minute', async () => {
    const { id } = await entry({ enabled: false })
    await runSchedule(id, NINE)
    fake.states[0]!.status = 'idle'
    await expect(runSchedule(id, NINE)).rejects.toThrow('already started in this minute')
    expect(fake.start).toHaveBeenCalledTimes(1)
  })

  it('refuses a late minute, which leaves the newer run as it is', async () => {
    const { id } = await entry()
    await runSchedule(id, TEN)
    fake.states[0]!.status = 'idle'
    await expect(runSchedule(id, NINE)).rejects.toThrow(RunRefused)
    await expect(runSchedule(id, TEN)).rejects.toThrow(RunRefused)
    expect(fake.start).toHaveBeenCalledTimes(1)
  })

  it('starts one session for two minutes that come together', async () => {
    const { id } = await entry()
    await runSchedule(id, NINE)
    fake.states[0]!.status = 'idle'
    const minutes = [TEN, new Date(TEN.getTime() + 60_000)]
    const results = await Promise.allSettled(minutes.map((minute) => runSchedule(id, minute)))
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
    expect(fake.start).toHaveBeenCalledTimes(2)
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

  it('names the copy from before the last change', async () => {
    await entry()
    const file = join(process.env.YACO_HOME!, 'schedules.json')
    const before = readFileSync(file, 'utf-8')
    await addSchedule({ ...JSON.parse(before)[0], name: 'second' })
    writeFileSync(file, '')
    const { message } = await runDue(NINE).then(() => new Error('no error'), (error: Error) => error)
    expect(readFileSync(/last change, at \S+, is (.+)$/.exec(message)![1]!, 'utf-8')).toBe(before)
  })

  it.each(['', '{"session": "a', '\0\0', 'null'])('a damaged last run %j stops neither the list nor the next run', async (text) => {
    const { id } = await entry()
    await runSchedule(id, NINE)
    fake.states[0]!.status = 'idle'
    writeFileSync(join(process.env.YACO_HOME!, 'schedule-runs', id, `${minuteOf(NINE)}.json`), text)
    expect((await readScheduleList(TEN, () => [])).schedules).toHaveLength(1)
    await runSchedule(id, TEN)
    expect(fake.start).toHaveBeenCalledTimes(2)
  })

  const good = { id: '00000000-0000-4000-8000-000000000001', name: 'a', project: 'demo', provider: 'claude', prompt: 'x', cron: '0 * * * *', enabled: true }
  it.each([
    ['an ID that is a path', { ...good, id: '..' }],
    ['no cron', { ...good, cron: undefined }],
    ['a prompt that is an option', { ...good, prompt: '--x' }],
    ['an ID that is there two times', good],
    ['no object', null],
  ])('refuses the whole file for a row with %s, and leaves all files', async (_case, bad) => {
    const file = join(process.env.YACO_HOME!, 'schedules.json')
    const text = JSON.stringify([good, bad])
    writeFileSync(file, text)
    await expect(removeSchedule('..')).rejects.toThrow('not a valid schedule file: row 2')
    await expect(runDue(NINE)).rejects.toThrow('row 2')
    expect(readFileSync(file, 'utf-8')).toBe(text)
    expect(existsSync(join(process.env.YACO_HOME!, 'projects.json'))).toBe(true)
    expect(fake.start).not.toHaveBeenCalled()
  })

  it('reads a schedule of a project that is gone', async () => {
    writeFileSync(join(process.env.YACO_HOME!, 'schedules.json'), JSON.stringify([{ ...good, project: 'gone' }]))
    expect(await listSchedules(NINE)).toHaveLength(1)
  })

  it('keeps all changes that come at the same time', async () => {
    await Promise.all(['a', 'b', 'c', 'd'].map((name) => entry({ name })))
    expect((await listSchedules(NINE)).map((s) => s.name).sort()).toEqual(['a', 'b', 'c', 'd'])
  })
})
