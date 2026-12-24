import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const fake = vi.hoisted(() => ({ states: [] as object[], start: vi.fn() }))
vi.mock('../../lib/agent', () => ({ startAgentSession: fake.start, readStateFiles: async () => fake.states }))
vi.mock('../../lib/session-state', () => ({ readSessionState: async () => fake.states[0] ?? null }))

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
  fake.states = []
  fake.start.mockReset().mockImplementation(async (_provider: string, handle: string) => {
    fake.states = [{ handle, createdAt: 'now', status: 'processing' }]
    return { handle, sessionId: '' }
  })
})

const INPUT = { name: 'triage', project: 'demo', provider: 'codex', prompt: 'look', cron: '0 9 * * 1-5', enabled: true }
const send = (method: string, path: string, body?: unknown, type = 'application/json') =>
  scheduleRoutes.request(path, { method, headers: { 'content-type': type }, body: body === undefined ? undefined : JSON.stringify(body) })
const list = async () => await (await scheduleRoutes.request('/')).json() as { timeZone: string; schedules: Array<Record<string, unknown>> }
const create = async () => (await (await send('POST', '/', INPUT)).json() as { id: string }).id

describe('/api/schedules', () => {
  it('creates, lists, changes and deletes', async () => {
    const id = await create()
    const { timeZone, schedules } = await list()
    expect(timeZone).toBeTruthy()
    expect(schedules).toEqual([{ id, ...INPUT, nextRun: expect.any(String), lastRun: null }])

    expect((await send('PUT', `/${id}`, { ...INPUT, enabled: false })).status).toBe(200)
    expect((await list()).schedules[0]).toMatchObject({ enabled: false, nextRun: null })

    expect((await send('DELETE', `/${id}`)).status).toBe(200)
    expect((await list()).schedules).toEqual([])
  })

  it('runs now, and refuses a second run while the first one works', async () => {
    const id = await create()
    expect((await send('POST', `/${id}/run`)).status).toBe(200)
    expect((await send('POST', `/${id}/run`)).status).toBe(409)
    expect(fake.start).toHaveBeenCalledTimes(1)
    expect((await list()).schedules[0].lastRun).toMatchObject({ session: expect.stringMatching(/^triage-\d{4}-\d{4}$/) })
  })

  it('turns off a schedule whose project is gone, and does not turn it on', async () => {
    const id = await create()
    writeFileSync(join(process.env.YACO_HOME!, 'projects.json'), '[]')
    expect((await send('PUT', `/${id}`, { ...INPUT, enabled: false })).status).toBe(200)
    expect((await send('PUT', `/${id}`, INPUT)).status).toBe(400)
  })

  it('refuses each write that is not JSON: another origin could send it', async () => {
    const id = await create()
    expect((await send('POST', '/', INPUT, 'text/plain')).status).toBe(415)
    expect((await scheduleRoutes.request(`/${id}/run`, { method: 'POST' })).status).toBe(415)
    expect((await scheduleRoutes.request(`/${id}`, { method: 'DELETE' })).status).toBe(415)
    expect(fake.start).not.toHaveBeenCalled()
  })

  it.each([
    ['name', ''], ['name', '-x'], ['name', 'a b'], ['name', '../x'], ['name', 'a'.repeat(41)], ['name', 'a.b'],
    ['project', 'none'], ['project', 3], ['provider', 'shell'], ['provider', 'none'],
    ['prompt', '  '], ['prompt', '--dangerous'], ['prompt', 'a\0b'], ['prompt', 'x'.repeat(8193)], ['prompt', "'".repeat(2049)], ['prompt', '中'.repeat(2731)],
    ['cron', 'x'], ['cron', '0 0 30 2 *'], ['cron', null], ['enabled', 'yes'],
  ])('refuses %s = %j', async (field, value) => {
    expect((await send('POST', '/', { ...INPUT, [field]: value })).status).toBe(400)
    expect((await list()).schedules).toEqual([])
  })

  it('takes a prompt at the limit', async () => {
    expect((await send('POST', '/', { ...INPUT, prompt: "'".repeat(2048) })).status).toBe(200)
  })

  it('answers 400 to a body that is not JSON and 404 to an unknown id', async () => {
    const headers = { 'content-type': 'application/json' }
    expect((await scheduleRoutes.request('/', { method: 'POST', headers, body: '{' })).status).toBe(400)
    expect((await send('PUT', '/none', INPUT)).status).toBe(404)
    expect((await send('DELETE', '/none')).status).toBe(404)
    expect((await send('POST', '/none/run')).status).toBe(404)
  })

  it('says why when the file cannot be read', async () => {
    writeFileSync(join(process.env.YACO_HOME!, 'schedules.json'), '{')
    const res = await scheduleRoutes.request('/')
    expect(res.status).toBe(500)
    expect((await res.json() as { error: string }).error).toContain('not a valid schedule file')
  })
})
