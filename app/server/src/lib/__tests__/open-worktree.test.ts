import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'fs'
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
})
afterAll(() => rmSync(mock.root, { recursive: true, force: true }))
beforeEach(() => vi.clearAllMocks())

it('opens a worktree of the project, and watches only one that is not the primary', async () => {
  const project = { name: 'p', path: join(mock.root, 'repo') }
  expect(await openWorktree(project, project.path)).toBe(project.path)
  expect(await openWorktree(project, mock.root)).toBeNull()
  expect(mock.watched).not.toHaveBeenCalled()
  expect(await openWorktree(project, join(mock.root, 'link'))).toBe(tree)
  expect(mock.watched).toHaveBeenCalledExactlyOnceWith(tree, { project: 'p', worktree: join(mock.root, 'link') })
})

it('takes one spelling of a path, because the watcher keeps each one', async () => {
  const project = { name: 'p', path: join(mock.root, 'repo') }
  for (const spelling of [`${tree}/`, `${mock.root}//tree`, `${tree}/.`, 'tree', '']) expect(await openWorktree(project, spelling)).toBeNull()
  expect(mock.watched).not.toHaveBeenCalled()
})

it('watches again what a page shows, and skips what is no worktree', async () => {
  const page = {}
  const shown = [{ project: 'p', worktree: tree }, { project: 'gone', worktree: tree }, { project: 'p', worktree: '/etc' }]
  await openShownWorktrees(page, shown)
  expect(mock.shown).toHaveBeenCalledExactlyOnceWith(page, shown)
  expect(mock.watched).toHaveBeenCalledExactlyOnceWith(tree, shown[0])
})
