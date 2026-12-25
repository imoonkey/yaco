import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('../../lib/projects', () => ({ loadProjects: async () => [{ name: 'p', path: '/p' }] }))
vi.mock('../../lib/constants', async (orig) => ({
  ...await orig<typeof import('../../lib/constants')>(),
  COMMAND_TIMEOUT_MS: 1_000,
}))

const { sessionRoutes } = await import('../sessions')
const { pasteTextToSession, startShellSession } = await import('../../lib/terminal')

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sessions-tmux-hang-'))
  // The child of the script holds the pipes open after a kill of the script.
  writeFileSync(join(dir, 'tmux'), `#!/bin/sh\necho $$ >> '${dir}/pids'\nsleep 4\nexit 1\n`)
  chmodSync(join(dir, 'tmux'), 0o755)
  writeFileSync(join(dir, 'shell-1.json'), JSON.stringify({ name: 'shell-1', project: 'p', cwd: '/p', createdAt: '2026-05-10T00:00:00.000Z' }))
  vi.stubEnv('PATH', `${dir}:${process.env.PATH}`)
  vi.stubEnv('WORKFLOW_SHELL_SESSIONS_DIR', dir)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

it('GET / answers when tmux does not, and keeps the shell session but no tmux process', async () => {
  const list = async () => (await sessionRoutes.request('/')).json()
  const start = Date.now()
  for (const sessions of await Promise.all([list(), list()])) {
    expect(sessions).toEqual([{ name: 'shell-1', provider: 'shell', status: 'idle', project: 'p', createdAt: expect.any(String), summary: '' }])
  }
  expect(Date.now() - start).toBeLessThan(3_000)
  expect(existsSync(join(dir, 'shell-1.json'))).toBe(true)
  const pids = readFileSync(join(dir, 'pids'), 'utf-8').trim().split('\n').map(Number)
  expect(pids).toHaveLength(2)
  for (const pid of pids) await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow('ESRCH'))
})

it('the text of a session and a paste are an error when tmux does not answer', async () => {
  expect((await sessionRoutes.request('/worker/text')).status).toBe(500)
  await expect(pasteTextToSession('worker', 'hello')).rejects.toThrow(/no answer/)
}, 4_000)

it('no answer about the tmux server is not "there is no server"', async () => {
  const calls = join(dir, 'calls')
  writeFileSync(join(dir, 'tmux'), `#!/bin/sh\necho "$1" >> '${calls}'\nif [ "$1" = list-sessions ]; then exec sleep 4; fi\nexit 1\n`)
  await expect(startShellSession('/p', 'p', 'shell-9')).rejects.toThrow(/no answer/)
  expect(readFileSync(calls, 'utf-8')).not.toContain('new-session')
})

it('a tmux that is slow to make a session makes one shell of the app', async () => {
  writeFileSync(join(dir, 'tmux'), `#!/bin/sh\ncase "$1" in new-session) sleep 2;; has-session) exit 1;; esac\nexit 0\n`)
  await expect(startShellSession('/p', 'p', 'shell-9')).resolves.toBe('shell-9')
  expect(existsSync(join(dir, 'shell-9.json'))).toBe(true)
})
