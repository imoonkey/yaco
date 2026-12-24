/** The timer, with a fake clock and a `yaco` that only records its arguments. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
const save = (cron: string, enabled = true) => writeFileSync(join(home, 'schedules.json'), JSON.stringify([
  { id: '00000000-0000-4000-8000-000000000001', name: 'a', project: 'demo', provider: 'claude', prompt: 'x', cron, enabled },
]))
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
  expect(args).toEqual(['schedule', 'run', '--due', new Date('2026-12-24T09:03:01').toISOString(), '--json'])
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
