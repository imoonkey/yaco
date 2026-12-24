import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

let root: string
let repo: string
let worktree: string
vi.mock('../../lib/projects', () => ({
  loadProjects: () => Promise.resolve([{ name: 'p', path: repo }]),
}))
vi.mock('../../lib/project-watcher', () => ({ ensureWorktreeWatched: async () => {} }))

const { gitRoutes } = await import('../git')

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' })

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'git-refs-')))
  repo = join(root, 'repo')
  worktree = join(root, 'wt')
  git(root, 'init', '-q', '-b', 'main', repo)
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'on main')
  git(repo, 'worktree', 'add', '-q', '-b', 'topic', worktree)
  git(worktree, 'commit', '-q', '--allow-empty', '-m', 'on topic')
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('git refs of a request', () => {
  it.each(['diff?path=a.txt&', 'compare?'])('%s refuses a ref that git would read as an option', async (route) => {
    const file = join(root, 'written')
    const option = encodeURIComponent(`--output=${file}`)
    for (const refs of [`base=${option}&compare=HEAD`, `base=HEAD&compare=${option}`]) {
      expect((await gitRoutes.request(`/p/${route}${refs}`)).status).toBe(400)
      expect(existsSync(file)).toBe(false)
    }
  })

  it('lists the commits of the checkout that the request names', async () => {
    const newest = async (query = '') =>
      (await (await gitRoutes.request(`/p/refs${query}`)).json()).recentCommits[0].subject
    expect(await newest()).toBe('on main')
    expect(await newest(`?worktree=${encodeURIComponent(worktree)}`)).toBe('on topic')
  })
})
