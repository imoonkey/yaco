/** The timer, with a fake clock and a `yaco` that only records its arguments. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const yaco = vi.hoisted(() => vi.fn(async () => ({})))
vi.mock('../yaco-cli', () => ({ runYacoJson: yaco }))

import { startScheduler, stopScheduler } from '../scheduler'

const originalHome = process.env.YACO_HOME
let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'yaco-scheduler-'))
  process.env.YACO_HOME = home
  yaco.mockClear()
  vi.useFakeTimers({ now: new Date('2026-12-24T09:00:30'), toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})
afterEach(() => {
  stopScheduler()
  vi.useRealTimers()
  if (originalHome === undefined) delete process.env.YACO_HOME
  else process.env.YACO_HOME = originalHome
  rmSync(home, { recursive: true, force: true })
})

/** As the CLI does: the server is not told. */
const save = (cron: string, enabled = true, at = new Date()) => {
  const file = join(home, 'schedules.json')
  writeFileSync(file, JSON.stringify([
    { id: '00000000-0000-4000-8000-000000000001', name: 'a', project: 'demo', provider: 'claude', prompt: 'x', cron, enabled },
  ]))
  utimesSync(file, at, at)
}
const realTimeout = setTimeout
const nextMinute = async () => {
  await vi.advanceTimersByTimeAsync(60_000)
  await new Promise((resolve) => realTimeout(resolve, 50)) // The read of the file.
}

it('asks the CLI to start what is due, sees a change of the file, and does not make up a missed time', async () => {
  save('59 8 * * *')
  startScheduler()
  await nextMinute()
  expect(yaco).not.toHaveBeenCalled()
  save('3 9 * * *')
  await nextMinute()
  expect(yaco).not.toHaveBeenCalled()
  await nextMinute()
  await vi.waitFor(() => expect(yaco).toHaveBeenCalledTimes(1))
  const [args] = yaco.mock.calls[0] as unknown as [string[]]
  expect(args.slice(0, 4)).toEqual(['schedule', 'run', '--due', new Date('2026-12-24T09:03:01').toISOString()])
  save('* * * * *', false)
  await nextMinute()
  save('5 9 * * *')
  await nextMinute()
  await vi.waitFor(() => expect(yaco).toHaveBeenCalledTimes(2))
  expect((yaco.mock.calls[1] as unknown as [string[]])[0][3]).toBe(new Date('2026-12-24T09:05:01').toISOString())
})

it('starts what is due in the minute of its own start', async () => {
  save('0 9 * * *')
  startScheduler()
  await vi.waitFor(() => expect(yaco).toHaveBeenCalledTimes(1))
  expect((yaco.mock.calls[0] as unknown as [string[]])[0][3]).toBe(new Date('2026-12-24T09:00:30').toISOString())
})

it('makes Node read the time zone again at each tick, unless TZ is set', async () => {
  const env = process.env
  const deleted: PropertyKey[] = []
  process.env = new Proxy({ ...env }, {
    deleteProperty: (target, key) => { deleted.push(key); return Reflect.deleteProperty(target, key) },
  })
  try {
    process.env.TZ = 'UTC'
    startScheduler()
    expect(deleted).toEqual([])
    delete process.env.TZ
    await nextMinute()
    expect(deleted).toEqual(['TZ', 'TZ'])
  } finally {
    process.env = env
  }
})

it('has a tick file while it runs', async () => {
  startScheduler()
  const file = join(home, 'schedule-runs', '.tick')
  await vi.waitFor(() => expect(existsSync(file)).toBe(true))
  stopScheduler()
  expect(existsSync(file)).toBe(false)
})

const LONG_AGO = new Date('2026-12-01T00:00')
const HALF_PAST_EIGHT = new Date('2026-12-24T08:30:00')
const lookedAt = () => statSync(join(home, 'schedule-runs', '.look'), { throwIfNoEntry: false })?.mtime
/** The server ran until 08:30, and starts again at the time of the clock. */
async function runUntilHalfPastEight(): Promise<void> {
  vi.setSystemTime(HALF_PAST_EIGHT)
  startScheduler()
  await vi.waitFor(() => expect(lookedAt()).toEqual(HALF_PAST_EIGHT))
  stopScheduler()
}

it('asks for what came while it was down, one time', async () => {
  save('0 9 * * *', true, LONG_AGO)
  await runUntilHalfPastEight()
  vi.setSystemTime(new Date('2026-12-24T11:10:00'))
  startScheduler()
  await vi.waitFor(() => expect(yaco).toHaveBeenCalledTimes(1))
  expect((yaco.mock.calls[0] as unknown as [string[]])[0]).toEqual([
    'schedule', 'run', '--due', new Date('2026-12-24T11:10').toISOString(), '--since', HALF_PAST_EIGHT.toISOString(), '--json',
  ])
  await nextMinute()
  expect(yaco).toHaveBeenCalledTimes(1)
})

it('asks again for a minute whose starts did not come to their end', async () => {
  save('0 9 * * *', true, LONG_AGO)
  await runUntilHalfPastEight()
  vi.setSystemTime(new Date('2026-12-24T09:00:01'))
  yaco.mockRejectedValueOnce(new Error('killed'))
  startScheduler()
  await vi.waitFor(() => expect(yaco).toHaveBeenCalledTimes(1))
  stopScheduler()
  expect(lookedAt()).toEqual(HALF_PAST_EIGHT)
  vi.setSystemTime(new Date('2026-12-24T09:00:20'))
  startScheduler()
  await vi.waitFor(() => expect(yaco).toHaveBeenCalledTimes(2))
})

it.each([
  ['more than 12 hours ago', '2026-12-24T21:10:00', LONG_AGO],
  ['before the last change of the schedules', '2026-12-24T11:10:00', new Date('2026-12-24T10:00:10')],
])('does not ask for a time %s', async (_case, now, changedAt) => {
  save('0 9 * * *', true, changedAt)
  await runUntilHalfPastEight()
  vi.setSystemTime(new Date(now))
  startScheduler()
  await nextMinute()
  expect(yaco).not.toHaveBeenCalled()
})
