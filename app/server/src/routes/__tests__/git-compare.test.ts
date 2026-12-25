import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'fs/promises'
import { execFileSync } from 'child_process'
import { join } from 'path'
import { tmpdir } from 'os'

let root: string
vi.mock('../../lib/projects', () => ({
  loadProjects: () => Promise.resolve([{ name: 'test-project', path: root }]),
}))

const { gitRoutes } = await import('../git')

const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf-8' })
const write = (path: string, text: string) => writeFile(join(root, path), text)
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}\n`).join('')
function commit(message: string) {
  git('add', '-A')
  git('commit', '-qm', message)
}

async function get(route: string, query: Record<string, string>): Promise<{ files: object[]; stats: object; diff: string }> {
  const res = await gitRoutes.request(`/test-project/${route}?${new URLSearchParams(query)}`)
  expect(res.status).toBe(200)
  return res.json() as never
}
const compare = (base: string, head: string) => get('compare', { base, compare: head })
const diff = async (path: string, base?: string, head?: string) => (await get('diff', { path, ...(base && head && { base, compare: head }) })).diff

describe('a branch against its base', () => {
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'git-compare-test-'))
    git('init', '-q', '-b', 'main')
    git('config', 'user.email', 'test@test')
    git('config', 'user.name', 'test')
    await write('kept.txt', lines(20))
    await write('old.txt', lines(20))
    commit('base')
    git('checkout', '-qb', 'task')
    await write('task.txt', 'task\n')
    commit('task')
    git('checkout', '-q', 'main')
    await write('later.txt', 'later\n')
    commit('main moves on')
    git('checkout', '-q', 'task')
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  it('leaves out what the base got after the branch began', async () => {
    const own = [{ path: 'task.txt', status: 'A' }]
    expect(await compare('main', 'HEAD')).toEqual({ base: 'main', files: own, stats: { added: 1, deleted: 0 }, commits: [{ hash: expect.any(String), subject: 'task' }] })
    expect((await compare('main', 'Working Tree')).files).toEqual(own)
    expect(await diff('later.txt', 'main', 'HEAD')).toBe('')
  })

  it('is without a base against the branch where the worktree began, while there is one', async () => {
    await writeFile(join(root, '.git/yaco-base'), 'milestone')
    expect(await get('compare', { compare: 'Working Tree' })).toMatchObject({ base: 'main' })
    git('branch', 'milestone')
    await write('leaf.txt', 'leaf\n')
    commit('leaf')
    expect(await get('compare', { compare: 'Working Tree' })).toMatchObject({ base: 'milestone', files: [{ path: 'leaf.txt' }] })
    git('update-ref', 'refs/remotes/origin/milestone', 'milestone')
    git('branch', '-D', 'milestone')
    expect(await get('compare', { compare: 'Working Tree' })).toMatchObject({ base: 'origin/milestone', files: [{ path: 'leaf.txt' }] })
  })

  it('names the commits of the branch, newest first, without merges', async () => {
    await write('second.txt', 'second\n')
    commit('a\ttab: 图')
    git('merge', '-q', '--no-edit', 'main')
    const { commits } = await compare('main', 'Working Tree') as unknown as { commits: { hash: string; subject: string }[] }
    expect(commits.map(({ subject }) => subject)).toEqual(['a\ttab: 图', 'task'])
    expect((await compare(`${commits[0].hash}^`, commits[0].hash)).files).toEqual([{ path: 'second.txt', status: 'A' }])
  })

  it('shows a deleted file that is written again as one new file', async () => {
    git('rm', '-q', 'kept.txt')
    git('commit', '-qm', 'delete')
    await write('kept.txt', 'again\n')
    expect((await compare('main', 'Working Tree')).files).toEqual([{ path: 'task.txt', status: 'A' }, { path: 'kept.txt', status: 'U' }])
    expect(await diff('kept.txt', 'main', 'Working Tree')).toContain('+again')
  })

  it('compares two branches without a common commit directly', async () => {
    git('checkout', '-q', '--orphan', 'alone')
    commit('alone')
    expect((await compare('main', 'alone')).files).toEqual([{ path: 'later.txt', status: 'D' }, { path: 'task.txt', status: 'A' }])
  })

  it('has the new files that are not in git yet, and their diff', async () => {
    await mkdir(join(root, 'new'))
    await write('new/图 表.txt', 'new\n')
    expect((await compare('main', 'Working Tree')).files).toContainEqual({ path: 'new/图 表.txt', status: 'U' })
    expect(await diff('new/图 表.txt', 'main', 'Working Tree')).toContain('+new')
    expect((await compare('main', 'HEAD')).files).toHaveLength(1)
  })

  it('shows a renamed file with its old name, and only its changed lines', async () => {
    await rename(join(root, 'old.txt'), join(root, 'moved.txt'))
    await write('moved.txt', lines(20).replace('line 7\n', 'line seven\n'))
    git('add', '-A')
    const moved = { path: 'moved.txt', status: 'M', from: 'old.txt' }
    const status = await get('status', {}) as unknown as { changes: object[] }
    expect(status.changes).toEqual([moved])
    expect(await diff('moved.txt')).toMatch(/^-line 7\n\+line seven$/m)
    expect(await diff('moved.txt')).not.toContain('+line 1\n')
    commit('move')
    expect((await compare('main', 'HEAD')).files).toContainEqual(moved)
    expect(await diff('moved.txt', 'main', 'HEAD')).toMatch(/^-line 7\n\+line seven$/m)
    expect(await diff('moved.txt', 'main', 'HEAD')).not.toContain('+line 1\n')
  })

  it('lists the files of a new folder, but a very large one as a folder', async () => {
    const paths = async (route: string, query = {}) => {
      const { changes, files } = await get(route, query) as unknown as Record<string, { path: string }[] | undefined>
      return (changes ?? files)!.map(({ path }) => path)
    }
    await mkdir(join(root, 'new/[deep]'), { recursive: true })
    await write('new/a.txt', 'a\n')
    await write('new/[deep]/图 b.txt', 'b\n')
    expect(await paths('status')).toEqual(['new/[deep]/图 b.txt', 'new/a.txt'])
    await mkdir(join(root, 'cache'))
    await Promise.all(Array.from({ length: 501 }, (_, i) => write(`cache/${i}`, '')))
    expect(await paths('status')).toEqual(['cache/', 'new/'])
    expect(await paths('compare', { base: 'main', compare: 'Working Tree' })).toEqual(['task.txt', 'cache/', 'new/'])
  })

  it('takes the branch main as the base, not a tag of that name', async () => {
    const files = (await get('compare', { compare: 'HEAD' })).files
    git('tag', 'main', git('commit-tree', '-m', 'other', 'HEAD^{tree}').trim())
    const tagged = await get('compare', { compare: 'HEAD' }) as unknown as { base: string; files: object[] }
    expect(tagged.base).toBe('heads/main')
    expect(tagged.files).toEqual(files)
    expect(files).not.toHaveLength(0)
  })

  it('knows the base of a repository, also when that is master', async () => {
    const base = async () => (await get('compare', { compare: 'Working Tree' }) as unknown as { base: string }).base
    expect(await base()).toBe('main')
    git('branch', '-m', 'main', 'master')
    expect(await base()).toBe('master')
  })

  it('shows a file that moved into a folder of its own name', async () => {
    await rm(join(root, 'old.txt'))
    await mkdir(join(root, 'old.txt'))
    await write('old.txt/a.txt', 'another\n')
    await write('old.txt/z.txt', `${lines(20)}more\n`)
    commit('folder')
    const text = await diff('old.txt/z.txt', 'main', 'HEAD')
    expect(text).toContain('+more')
    expect(text).not.toContain('another')
  })

  it('keeps a folder of worktrees as one entry', async () => {
    git('worktree', 'add', '-q', '-b', 'a', 'trees/a')
    git('worktree', 'add', '-q', '-b', 'b', 'trees/b')
    await write('new.txt', 'new\n')
    expect((await get('status', {}) as unknown as { changes: object[] }).changes).toEqual([{ path: 'trees/', status: 'U' }, { path: 'new.txt', status: 'U' }])
    expect((await compare('main', 'Working Tree')).files).toEqual([{ path: 'task.txt', status: 'A' }, { path: 'new.txt', status: 'U' }])
  })

  it('says that a folder has no repository', async () => {
    await rm(join(root, '.git'), { recursive: true })
    const res = await gitRoutes.request('/test-project/compare?base=main&compare=Working%20Tree')
    expect([res.status, (await res.json() as { error: string }).error]).toEqual([400, 'not a git repository'])
  })

  it('counts staged lines too', async () => {
    await write('kept.txt', `${lines(20)}staged\n`)
    git('add', '-A')
    expect((await get('status', {})).stats).toEqual({ added: 1, deleted: 0 })
  })
})
