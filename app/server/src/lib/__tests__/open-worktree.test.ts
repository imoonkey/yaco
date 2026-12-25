import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({ root: '', watched: vi.fn(async () => {}), shown: vi.fn() }))
vi.mock('../project-watcher', () => ({ ensureWorktreeWatched: mock.watched, showWorktrees: mock.shown }))
vi.mock('../projects', () => ({ loadProjects: async () => [{ name: 'p', path: join(mock.root, 'repo') }] }))

import { openShownWorktrees, openWorktree } from '../open-worktree'

let tree: string
beforeAll(() => {
  mock.root = realpathSync(mkdtempSync(join(tmpdir(), 'open-worktree-')))
  const repo = join(mock.root, 'repo')
  tree = join(mock.root, 'tree')
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, stdio: 'pipe' })
  git('init', '-q')
  git('commit', '-q', '--allow-empty', '-m', 'x')
  git('worktree', 'add', '-q', tree)
  symlinkSync(tree, join(mock.root, 'link'))
  symlinkSync('.', join(tree, 'self'))
  symlinkSync(repo, join(mock.root, 'repo-link'))
  git('worktree', 'add', '-q', join(mock.root, 'old/moved'))
  renameSync(join(mock.root, 'old'), join(mock.root, 'new'))
  symlinkSync(join(mock.root, 'new'), join(mock.root, 'old'))
})
afterAll(() => rmSync(mock.root, { recursive: true, force: true }))
beforeEach(() => vi.clearAllMocks())

it('opens a worktree of the project, and watches only one that is not the primary', async () => {
  const project = { name: 'p', path: join(mock.root, 'repo') }
  expect(await openWorktree(project, project.path)).toBe(project.path)
  expect(await openWorktree(project, mock.root)).toBeNull()
  expect(mock.watched).not.toHaveBeenCalled()
  expect(await openWorktree(project, tree)).toBe(tree)
  expect(mock.watched).toHaveBeenCalledExactlyOnceWith(tree, { project: 'p', worktree: tree })
})

it('takes only the real path and the one that git lists, because the watcher keeps each spelling', async () => {
  const project = { name: 'p', path: join(mock.root, 'repo') }
  const spellings = [`${tree}/`, `${mock.root}//tree`, `${tree}/.`, 'tree', '', join(mock.root, 'link'), join(tree, 'self'), join(tree, 'self/self')]
  for (const spelling of spellings) expect(await openWorktree(project, spelling), spelling).toBeNull()
  expect(mock.watched).not.toHaveBeenCalled()

  // Its folder moved to another disk, and a link is in the old place.
  const [listed, real] = [join(mock.root, 'old/moved'), join(mock.root, 'new/moved')]
  expect(await openWorktree(project, listed)).toBe(real)
  expect(await openWorktree(project, real)).toBe(real)
})

it('opens the worktrees of a project behind a link, as git lists them', async () => {
  const project = { name: 'p', path: join(mock.root, 'repo-link') }
  expect(await openWorktree(project, join(mock.root, 'repo'))).toBe(project.path)
  expect(await openWorktree(project, tree)).toBe(tree)
})

it('watches again what a page shows, and skips what is no worktree', async () => {
  const page = {}
  const shown = [{ project: 'p', worktree: tree }, { project: 'gone', worktree: tree }, { project: 'p', worktree: '/etc' }]
  await openShownWorktrees(page, shown)
  expect(mock.shown).toHaveBeenCalledExactlyOnceWith(page, shown)
  expect(mock.watched).toHaveBeenCalledExactlyOnceWith(tree, shown[0])
})
