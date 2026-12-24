import { homedir } from 'os'
import { beforeEach, expect, it, vi } from 'vitest'

/** The arguments of each `yaco` command. */
const calls = vi.hoisted((): string[][] => [])
vi.mock('child_process', async (original) => ({
  ...(await original<typeof import('child_process')>()),
  execFile: (_file: string, args: string[], _options: object, done: (err: null, out: { stdout: string }) => void) => {
    calls.push(args)
    done(null, { stdout: JSON.stringify({ ok: true, data: { project: { name: args[4], path: args[5] } } }) })
  },
}))
vi.mock('../../lib/project-watcher', () => ({ watchProject: vi.fn(), unwatchProject: vi.fn() }))

const { projectRoutes } = await import('../projects')
beforeEach(() => { calls.length = 0 })

it.each([
  ['~/my app', `${homedir()}/my app`],
  ['~', homedir()],
  ['~other/app', '~other/app'],
  ['/srv/~/app', '/srv/~/app'],
])('adds the folder %s as %s', async (path, expected) => {
  const res = await projectRoutes.request('/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'app', path }),
  })
  expect(res.status).toBe(201)
  expect(calls).toEqual([['project', 'add', '--json', '--', 'app', expected]])
})
