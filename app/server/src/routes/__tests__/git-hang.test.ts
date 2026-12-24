import { execFileSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let project: string
vi.mock('../../lib/projects', () => ({ loadProjects: async () => [{ name: 'p', path: project }] }))
vi.mock('../../lib/constants', async (orig) => ({
  ...await orig<typeof import('../../lib/constants')>(),
  GIT_COMMAND_TIMEOUT_MS: 1_000,
  SEARCH_INDEX_GIT_TIMEOUT_MS: 1_000,
}))

const { gitRoutes } = await import('../git')
const { taskRoutes } = await import('../tasks')
const { worktreeRoutes } = await import('../worktrees')
const { buildSearchIndex } = await import('../../lib/search-index')
const { clearColocatedReposCache, getColocatedRepos } = await import('../../lib/colocatedRepos')

let dir: string
/** From now on `git <command>` never ends. */
const hang = (command: string) => writeFileSync(join(dir, `hang-${command}`), '')
const initRepo = (path: string) => {
  mkdirSync(path, { recursive: true })
  for (const args of [['init', '-q', '-b', 'main'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init']]) {
    execFileSync('git', args, { cwd: path })
  }
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'git-hang-')))
  project = join(dir, 'project')
  initRepo(project)
  initRepo(join(project, 'nested'))
  initRepo(join(project, 'submodule'))
  execFileSync('git', ['add', 'submodule'], { cwd: project, stdio: 'ignore' })
  const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).trim()
  mkdirSync(join(dir, 'bin'))
  writeFileSync(join(dir, 'bin', 'git'), `#!/bin/sh\nif [ -e '${dir}/hang-'"$1" ]; then echo $$ >> '${dir}/pids'; exec sleep 20; fi\nexec '${git}' "$@"\n`)
  chmodSync(join(dir, 'bin', 'git'), 0o755)
  vi.stubEnv('PATH', `${join(dir, 'bin')}:${process.env.PATH}`)
  clearColocatedReposCache()
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
  const pids = existsSync(join(dir, 'pids')) ? readFileSync(join(dir, 'pids'), 'utf-8').trim().split('\n').map(Number) : []
  for (const pid of pids) await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow('ESRCH'))
  rmSync(dir, { recursive: true, force: true })
})

it('the status answers when `git ls-files` does not, and keeps the repos that it knew', async () => {
  const status = async () => (await gitRoutes.request('/p/status')).json()
  const known = await status()
  expect(known.changes.map((c: { path: string }) => c.path)).toEqual(['submodule', 'nested/'])
  hang('ls-files')
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 })
  expect(await status()).toEqual(known)
  expect(await getColocatedRepos(project)).toEqual(['nested'])

  rmSync(join(project, 'nested', '.git'), { recursive: true })
  vi.setSystemTime(Date.now() + 10_000)
  expect(await getColocatedRepos(project)).toEqual([])
}, 8_000)

it('the status answers when `git ls-files` never did', async () => {
  hang('ls-files')
  expect(await (await gitRoutes.request('/p/status')).json()).toMatchObject({ stale: false })
  expect(await getColocatedRepos(project)).toEqual(['nested', 'submodule'])
}, 8_000)

const addTask = () => {
  const tasks = join(project, '.yaco', 'plan', 'tasks')
  mkdirSync(tasks, { recursive: true })
  writeFileSync(join(tasks, 'tasks.json'), JSON.stringify({ a: { title: 'A', state: 'ready', worktree: 'a' } }))
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'task/a', join(project, '.yaco', 'worktrees', 'a')], { cwd: project })
}
const worktrees = () => worktreeRoutes.request('/p')
const tasks = async () => (await (await taskRoutes.request('/p')).json()).tasks

it('the worktrees stay when `git worktree list` does not answer', async () => {
  addTask()
  const known = await (await worktrees()).json()
  expect(known.worktrees).toHaveLength(2)
  expect((await tasks()).a.worktreeStatus).toMatchObject({ active: true })
  hang('worktree')
  expect(await (await worktrees()).json()).toEqual(known)
  expect((await tasks()).a.worktreeStatus).toMatchObject({ active: true })
}, 8_000)

it('a folder that is no repository any more has no known list', async () => {
  expect((await (await worktrees()).json()).worktrees).toHaveLength(1)
  rmSync(join(project, '.git'), { recursive: true })
  expect((await (await worktrees()).json()).worktrees).toEqual([])
  hang('worktree')
  expect((await worktrees()).status).toBe(500)
}, 8_000)

it('without a known list the worktrees are an error, and the tasks have no status', async () => {
  addTask()
  hang('worktree')
  expect((await worktrees()).status).toBe(500)
  const { a } = await tasks()
  expect(a).toMatchObject({ title: 'A' })
  expect(a).not.toHaveProperty('worktreeStatus')
}, 8_000)

it('the refs stay when git does not answer, and without known refs there is an error', async () => {
  const refs = () => gitRoutes.request('/p/refs')
  hang('branch')
  expect((await refs()).status).toBe(500)
  rmSync(join(dir, 'hang-branch'))
  const known = await (await refs()).json()
  expect(known.branches).toEqual(['main'])
  hang('branch')
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 })
  expect(await (await refs()).json()).toEqual(known)
}, 8_000)

it('ahead and behind stay when git does not answer', async () => {
  addTask()
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'more'], { cwd: join(project, '.yaco', 'worktrees', 'a') })
  const ahead = async () => (await (await worktrees()).json()).worktrees.map((w: { ahead: number }) => w.ahead)
  expect(await ahead()).toEqual([0, 1])
  hang('for-each-ref')
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'more'], { cwd: join(project, '.yaco', 'worktrees', 'a') })
  expect(await ahead()).toEqual([0, 2])
  hang('rev-list')
  expect(await ahead()).toEqual([0, 2])
}, 8_000)

it.each([[false, '--cached'], [true, '--ignored']])('a search index (ignored: %s) is an error when git does not answer', async (ignored, option) => {
  writeFileSync(join(project, 'a.txt'), '')
  expect((await buildSearchIndex(project, ignored)).map(f => f.path)).toContain('a.txt')
  const git = readFileSync(join(dir, 'bin', 'git'), 'utf-8')
  writeFileSync(join(dir, 'bin', 'git'), git.replace('\n', () => `\ncase "$*" in *${option}*) echo $$ >> '${dir}/pids'; exec sleep 20;; esac\n`))
  await expect(buildSearchIndex(project, ignored)).rejects.toThrow()
}, 8_000)
