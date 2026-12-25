/** The routes over a stub `yaco` that records its arguments and answers with one envelope. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const stub = vi.hoisted(() => ({ dir: '' }))
const watcher = vi.hoisted(() => ({ watchProject: vi.fn(async () => {}), unwatchProject: vi.fn() }))
vi.mock('../../lib/project-watcher', () => watcher)
vi.mock('../../lib/constants', async (original) => ({
  ...await original<typeof import('../../lib/constants')>(),
  get YACO_PATH() { return join(stub.dir, 'yaco') },
}))

import { projectRoutes } from '../projects'

function answer(envelope: object, exitCode = 0): void {
  writeFileSync(join(stub.dir, 'envelope'), `${JSON.stringify(envelope)}\n`)
  writeFileSync(join(stub.dir, 'yaco'), `#!/usr/bin/env bash
printf '%s|' "$@" > '${stub.dir}/argv'
cat '${stub.dir}/envelope' >&${exitCode ? 2 : 1}
exit ${exitCode}
`)
  chmodSync(join(stub.dir, 'yaco'), 0o755)
}
const argv = () => readFileSync(join(stub.dir, 'argv'), 'utf-8')
const send = (method: string, path: string, body?: unknown) =>
  projectRoutes.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })

beforeEach(() => {
  stub.dir = mkdtempSync(join(tmpdir(), 'yaco-projects-route-'))
  vi.clearAllMocks()
})
afterEach(() => rmSync(stub.dir, { recursive: true, force: true }))

it('makes each change through the CLI, and watches what is registered', async () => {
  const demo = { name: 'demo', path: '/demo' }
  answer({ ok: true, data: { project: demo } })
  const added = await send('POST', '/', demo)
  expect([added.status, await added.json(), argv()]).toEqual([201, demo, 'project|add|--json|--|demo|/demo|'])
  expect(watcher.watchProject).toHaveBeenCalledWith(demo)

  const removed = await send('DELETE', '/demo')
  expect([removed.status, await removed.json(), argv()]).toEqual([200, {}, 'project|remove|--json|--|demo|'])
  expect(watcher.unwatchProject).toHaveBeenCalledWith('/demo')

  answer({ ok: true, data: { projects: [demo] } })
  const order = await send('POST', '/reorder', { order: ['demo', '--x'] })
  expect([order.status, await order.json(), argv()]).toEqual([200, [demo], 'project|reorder|--json|--|demo|--x|'])
})

it.each([['INVALID', 400], ['USAGE', 400], ['CONFLICT', 409], ['NOT_FOUND', 404], ['LOCK', 500], ['IO', 500]])(
  'answers %s of the CLI with %i and the reason', async (code, status) => {
    answer({ ok: false, error: { code, message: 'the reason' } }, 1)
    const res = await send('DELETE', '/demo')
    expect([res.status, await res.json()]).toEqual([status, { error: 'the reason' }])
  })

it('answers 400 to a NUL byte, which no process can take', async () => {
  answer({ ok: true, data: {} })
  expect((await send('POST', '/', { name: 'a\0b', path: '/demo' })).status).toBe(400)
})

it('answers 500 when the CLI fails without an envelope', async () => {
  answer({}, 1)
  expect((await send('DELETE', '/demo')).status).toBe(500)
})

it.each([
  ['~/my app', `${homedir()}/my app`],
  ['~', homedir()],
  ['~other/app', '~other/app'],
  ['/srv/~/app', '/srv/~/app'],
])('adds the folder %s as %s', async (path, expected) => {
  answer({ ok: true, data: { project: { name: 'app', path: expected } } })
  expect((await send('POST', '/', { name: 'app', path })).status).toBe(201)
  expect(argv()).toBe(`project|add|--json|--|app|${expected}|`)
})

it('says which file is damaged', async () => {
  vi.stubEnv('YACO_HOME', stub.dir)
  writeFileSync(join(stub.dir, 'projects.json'), '[{"id":')
  const res = await send('GET', '/')
  expect(res.status).toBe(500)
  expect((await res.json() as { error: string }).error).toContain(`${join(stub.dir, 'projects.json')} is damaged`)
  vi.unstubAllEnvs()
})
