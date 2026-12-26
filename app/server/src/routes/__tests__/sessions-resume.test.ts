import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const paths = vi.hoisted(() => ({ dir: '' }))
vi.mock('../../lib/constants', async (original) => ({
  ...await original<typeof import('../../lib/constants')>(),
  get AGENT_SESSIONS_DIR() { return join(paths.dir, 'sessions') },
  get YACO_PATH() { return join(paths.dir, 'yaco') },
}))
vi.mock('../../lib/projects', () => ({ loadProjects: async () => [{ name: 'demo', path: paths.dir }] }))

import { sessionRoutes } from '../sessions'

const state = (handle: string, status = 'idle', pid = process.pid, sessionId = 'sid') => JSON.stringify({
  handle, provider: 'claude', sessionPath: paths.dir, pid, sessionId, status, createdAt: '2026-01-01T00:00:00.000Z',
})
const starts = () => existsSync(join(paths.dir, 'starts')) ? readFileSync(join(paths.dir, 'starts'), 'utf-8').trim().split('\n').length : 0

async function resumeIn(cwd: string, resumeId = 'sid'): Promise<{ name: string; folderGone: boolean }> {
  const response = await sessionRoutes.request('/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'claude', cwd, name: 'talk', resumeId }),
  })
  return await response.json() as { name: string; folderGone: boolean }
}
const resume = async () => (await resumeIn(paths.dir)).name

beforeAll(() => { paths.dir = realpathSync(mkdtempSync(join(tmpdir(), 'yaco-resume-'))) })
afterAll(() => rmSync(paths.dir, { recursive: true, force: true }))
beforeEach(() => {
  rmSync(join(paths.dir, 'sessions'), { recursive: true, force: true })
  rmSync(join(paths.dir, 'starts'), { force: true })
  mkdirSync(join(paths.dir, 'sessions'))
  writeFileSync(join(paths.dir, 'yaco'), `#!/bin/bash
[ "$2" = start ] || exit 1
pwd >> '${paths.dir}/starts'
sleep 0.2
echo '${state('HANDLE')}' | sed "s/HANDLE/\${!#}/" > "${paths.dir}/sessions/\${!#}.json"
`)
  chmodSync(join(paths.dir, 'yaco'), 0o755)
})

it('two resumes of one conversation at once give one session', async () => {
  expect(await Promise.all([resume(), resume()])).toEqual(['talk', 'talk'])
  expect(starts()).toBe(1)
})

it('gives the session that already runs the conversation', async () => {
  writeFileSync(join(paths.dir, 'sessions', 'running.json'), state('running'))
  expect(await resume()).toBe('running')
  expect(starts()).toBe(0)
})

it('starts a session that had no prompt anew, and does not take another one that waits for its first prompt', async () => {
  const pending = 'pending:awaiting-first-prompt'
  writeFileSync(join(paths.dir, 'sessions', 'waits.json'), state('waits', 'idle', process.pid, pending))
  expect((await resumeIn(paths.dir, pending)).name).toBe('talk')
  expect(starts()).toBe(1)
})

it.each([
  ['crashed', state('dead', 'crashed')],
  ['ended without a trace', state('dead', 'idle', 0x7ffffff0)],
])('starts a new session for the conversation of one that %s', async (_what, dead) => {
  writeFileSync(join(paths.dir, 'sessions', 'dead.json'), dead)
  expect(await resume()).toBe('talk')
  expect(starts()).toBe(1)
})

it('goes on in the worktree of the conversation, and in the main folder when that is gone', async () => {
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: paths.dir, stdio: 'ignore' })
  const worktree = join(paths.dir, '.yaco', 'worktrees', 'a')
  const folder = () => readFileSync(join(paths.dir, 'starts'), 'utf-8').trim()
  git('init', '-q')
  git('commit', '-q', '--allow-empty', '-m', 'x')
  git('worktree', 'add', '-q', worktree)
  mkdirSync(join(worktree, 'src'))

  expect(await resumeIn(join(worktree, 'src'))).toEqual({ name: 'talk', folderGone: false })
  expect(folder()).toBe(worktree)

  rmSync(join(paths.dir, 'sessions', 'talk.json'))
  rmSync(join(paths.dir, 'starts'))
  expect(await resumeIn(join(worktree, 'deleted'))).toEqual({ name: 'talk', folderGone: false })
  expect(folder()).toBe(worktree)

  rmSync(join(paths.dir, 'sessions', 'talk.json'))
  rmSync(join(paths.dir, 'starts'))
  git('worktree', 'remove', '--force', worktree)
  expect(await resumeIn(worktree)).toEqual({ name: 'talk', folderGone: true })
  expect(folder()).toBe(paths.dir)
})
