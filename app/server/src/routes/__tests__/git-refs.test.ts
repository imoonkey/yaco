import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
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

  it('compares with the working tree, and names a file as the disk does', async () => {
    writeFileSync(join(repo, '设计 1.md'), 'one\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'file')
    writeFileSync(join(repo, '设计 1.md'), 'two\n')
    const refs = (base: string, compare: string) => `base=${encodeURIComponent(base)}&compare=${encodeURIComponent(compare)}`
    const files = async (base: string, compare: string) =>
      (await (await gitRoutes.request(`/p/compare?${refs(base, compare)}`)).json()).files
    const diff = async (base: string, compare: string) =>
      (await (await gitRoutes.request(`/p/diff?path=${encodeURIComponent('设计 1.md')}&${refs(base, compare)}`)).json()).diff
    expect(await files('HEAD~1', 'HEAD')).toEqual([{ path: '设计 1.md', status: 'A' }])
    expect(await files('HEAD', 'Working Tree')).toEqual([{ path: '设计 1.md', status: 'M' }])
    expect(await diff('HEAD', 'Working Tree')).toContain('-one\n+two')
    expect(await diff('Working Tree', 'HEAD')).toContain('-two\n+one')
    expect(await files('Working Tree', 'Working Tree')).toEqual([])
    git(repo, 'mv', '设计 1.md', 'b.md')
    git(repo, 'commit', '-q', '-am', 'renamed')
    expect((await files('HEAD~1', 'HEAD')).map((f: { path: string }) => f.path)).toContain('b.md')
  })

  it('does not take a folder for a ref', async () => {
    mkdirSync(join(repo, 'folder'))
    expect((await gitRoutes.request('/p/compare?base=folder&compare=Working%20Tree')).status).toBe(400)
  })

  it('says that a ref is unknown', async () => {
    for (const route of ['compare?', 'diff?path=a&']) {
      const res = await gitRoutes.request(`/p/${route}base=nope&compare=HEAD`)
      expect(res.status).toBe(400)
      expect((await res.json()).error).toContain('nope')
    }
  })
})
