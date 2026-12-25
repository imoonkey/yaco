/** The routes over a `yaco` that only records its arguments. The rules of a schedule are
 *  tested in the CLI, and both together in `cli/test/integration/schedule.integration.ts`. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const yaco = vi.hoisted(() => vi.fn())
vi.mock('../../lib/agent', async (original) => ({ ...await original<typeof import('../../lib/agent')>(), readStateFiles: async () => [] }))
vi.mock('../../lib/yaco-cli', async (original) => ({ ...await original<typeof import('../../lib/yaco-cli')>(), runYacoJson: yaco }))

import { YacoCommandError } from '../../lib/yaco-cli'
import { scheduleRoutes } from '../schedules'

const originalHome = process.env.YACO_HOME
let home: string
beforeAll(() => { home = mkdtempSync(join(tmpdir(), 'yaco-schedules-route-')) })
afterAll(() => {
  if (originalHome === undefined) delete process.env.YACO_HOME
  else process.env.YACO_HOME = originalHome
  rmSync(home, { recursive: true, force: true })
})
beforeEach(() => {
  process.env.YACO_HOME = mkdtempSync(join(home, 'case-'))
  writeFileSync(join(process.env.YACO_HOME, 'projects.json'), JSON.stringify([{ id: 'demo', path: '/demo' }]))
  yaco.mockReset().mockResolvedValue({ schedule: { id: 'x' } })
})

const INPUT = { name: 'triage', project: 'demo', provider: 'codex', prompt: 'look', cron: '0 9 * * 1-5', session: 'same', enabled: true }
const ID = '00000000-0000-4000-8000-000000000001'
const FLAGS = ['--project=demo', '--provider=codex', '--prompt=look', '--cron=0 9 * * 1-5', '--session=same']
const send = (method: string, path: string, body?: unknown, type = 'application/json') =>
  scheduleRoutes.request(path, { method, headers: { 'content-type': type }, body: body === undefined ? undefined : JSON.stringify(body) })
const args = () => yaco.mock.calls.map((call) => call[0])

describe('/api/schedules', () => {
  it('lists what the file has', async () => {
    writeFileSync(join(process.env.YACO_HOME!, 'schedules.json'), JSON.stringify([{ id: ID, ...INPUT }]))
    const list = await (await scheduleRoutes.request('/')).json() as { timeZone: string; schedules: unknown[] }
    expect(list.timeZone).toBeTruthy()
    expect(list.schedules).toEqual([{ id: ID, ...INPUT, nextRun: expect.any(String), lastRun: null, earlierRuns: [] }])
    expect(yaco).not.toHaveBeenCalled()
  })

  it('makes each change through the CLI', async () => {
    expect(await (await send('POST', '/', INPUT)).json()).toEqual({ id: 'x' })
    await send('POST', '/', { ...INPUT, enabled: false })
    await send('PATCH', `/${ID}`, { ...INPUT, prompt: '--x' })
    await send('PATCH', `/${ID}`, { enabled: false })
    await send('DELETE', `/${ID}`)
    await send('POST', `/${ID}/run`)
    expect(args()).toEqual([
      ['schedule', 'add', ...FLAGS, '--json', '--', 'triage'],
      ['schedule', 'add', ...FLAGS, '--off', '--json', '--', 'triage'],
      ['schedule', 'set', '--name=triage', ...FLAGS.map((flag) => (flag === '--prompt=look' ? '--prompt=--x' : flag)), '--on', '--json', '--', ID],
      ['schedule', 'set', '--off', '--json', '--', ID],
      ['schedule', 'rm', '--json', '--', ID],
      ['schedule', 'run', '--json', '--', ID],
    ])
  })

  it.each([['INVALID', 400], ['NOT_FOUND', 404], ['CONFLICT', 409], ['IO', 500]])('answers %s of the CLI with %i and the reason', async (code, status) => {
    yaco.mockRejectedValue(new YacoCommandError('schedule run', { code, message: 'the reason' }))
    const res = await send('POST', `/${ID}/run`)
    expect(res.status).toBe(status)
    expect(await res.json()).toEqual({ error: 'the reason' })
  })

  it('refuses each write that is not JSON: another origin could send it', async () => {
    expect((await send('POST', '/', INPUT, 'text/plain')).status).toBe(415)
    expect((await scheduleRoutes.request(`/${ID}/run`, { method: 'POST' })).status).toBe(415)
    expect((await scheduleRoutes.request(`/${ID}`, { method: 'DELETE' })).status).toBe(415)
    expect(yaco).not.toHaveBeenCalled()
  })

  it('answers 400 to a schedule that is not valid, and to a body that is not JSON', async () => {
    const headers = { 'content-type': 'application/json' }
    expect((await scheduleRoutes.request('/', { method: 'POST', headers, body: '{' })).status).toBe(400)
    expect((await send('POST', '/', { ...INPUT, project: 3 })).status).toBe(400)
    for (const change of [{ cron: 3 }, { prompt: 'a\0b' }, { due: 'now' }, { enabled: 'yes' }]) {
      expect((await send('PATCH', `/${ID}`, change)).status).toBe(400)
    }
    expect(yaco).not.toHaveBeenCalled()
  })

  it('takes an id, not a name', async () => {
    expect((await send('DELETE', '/triage')).status).toBe(404)
    expect((await send('PATCH', '/triage', { enabled: false })).status).toBe(404)
    expect((await send('POST', '/triage/run')).status).toBe(404)
    expect(yaco).not.toHaveBeenCalled()
  })

  it('says why when the file cannot be read', async () => {
    writeFileSync(join(process.env.YACO_HOME!, 'schedules.json'), '{')
    const res = await scheduleRoutes.request('/')
    expect(res.status).toBe(500)
    expect((await res.json() as { error: string }).error).toContain('not a valid schedule file')
  })
})
