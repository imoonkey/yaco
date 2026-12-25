import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtemp, readFile, rm, utimes, writeFile } from 'fs/promises'
import { realpathSync } from 'fs'
import { execFileSync } from 'child_process'
import { basename, join } from 'path'
import { tmpdir } from 'os'
import { fileURLToPath } from 'url'

// Mock loadProjects to point a named project at our temp repo.
let testProjectPath: string
vi.mock('../../lib/projects', () => ({
  loadProjects: () => Promise.resolve([{ name: 'test-project', path: testProjectPath }]),
}))

// The CLI of this checkout, with the real git.
vi.mock('../../lib/constants', async (orig) => ({
  ...await orig<typeof import('../../lib/constants')>(),
  YACO_PATH: fileURLToPath(new URL('../../../../../cli/bin/yaco.mjs', import.meta.url)),
}))

const { worktreeRoutes } = await import('../worktrees')
const worktreeLib = await import('../../lib/worktree')
const { addSSEClient, removeSSEClient } = await import('../../lib/notify')

function git(args: string[], cwd: string): void {
  execFileSync('git', args, { cwd })
}
// Init on `main` so worktreeStatus's `main...HEAD` ahead/behind is deterministic.
function gitInit(dir: string): void {
  execFileSync('git', ['init', '-q', '-b', 'main', dir])
  git(['config', 'user.email', 'test@test'], dir)
  git(['config', 'user.name', 'test'], dir)
}
// Identity check that is robust to a symlinked $TMPDIR (macOS /var -> /private/var).
function sameRealpath(a: string, b: string): boolean {
  return realpathSync(a) === realpathSync(b)
}

interface WorktreeInfo {
  id: string
  name: string
  branch: string
  head: string
  isPrimary: boolean
  dirty: boolean
  ahead: number
  behind: number
  rebasing?: true
}

async function fetchWorktrees(): Promise<WorktreeInfo[]> {
  const res = await worktreeRoutes.request('/test-project')
  expect(res.status).toBe(200)
  return (await res.json()).worktrees
}

let externalParent: string

describe('GET /:project — worktrees', () => {
  beforeEach(async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'worktrees-route-test-'))
    externalParent = await mkdtemp(join(tmpdir(), 'worktrees-route-ext-'))
    gitInit(testProjectPath)
    // Mirror `yaco worktree create`: .yaco/worktrees/ is excluded, so internal
    // worktrees don't show up as untracked noise in the primary's `git status`.
    await writeFile(join(testProjectPath, '.git', 'info', 'exclude'), '/.yaco/worktrees/\n')
    await writeFile(join(testProjectPath, 'base.md'), 'base\n')
    git(['add', '-A'], testProjectPath)
    git(['commit', '-qm', 'init'], testProjectPath)
  })

  afterEach(async () => {
    await rm(testProjectPath, { recursive: true, force: true })
    await rm(externalParent, { recursive: true, force: true })
  })

  it('signals the list and the tasks of the project when the flags come late', async () => {
    const statuses = vi.spyOn(worktreeLib, 'worktreeStatuses')
    const sent: string[] = []
    const page = (event: string, data: string) => { sent.push(`${event} ${data}`) }
    addSSEClient(page, true)
    try {
      await fetchWorktrees()
      expect(sent).toEqual([])
      statuses.mock.calls[0][2]!()
      expect(sent).toEqual(['worktrees', 'tasks'].map(channel => `refresh:scoped ${JSON.stringify({ channel, scopes: [{ project: 'test-project' }] })}`))
    } finally {
      removeSSEClient(page)
      statuses.mockRestore()
    }
  })

  it('returns 404 for an unknown project', async () => {
    const res = await worktreeRoutes.request('/nope')
    expect(res.status).toBe(404)
  })

  it('lists the primary checkout alone for a fresh repo', async () => {
    const wts = await fetchWorktrees()

    expect(wts).toHaveLength(1)
    expect(wts[0].isPrimary).toBe(true)
    expect(wts[0].name).toBe(`${basename(testProjectPath)} (primary)`)
    expect(sameRealpath(wts[0].id, testProjectPath)).toBe(true)
    expect(wts[0].head).toMatch(/^[0-9a-f]{7}$/)
    expect(wts[0].branch).toBe('main')
    expect(wts[0].ahead).toBe(0)
    expect(wts[0].behind).toBe(0)
  })

  it('names the branch that a rebase works on, with its counts', async () => {
    const path = join(testProjectPath, '.yaco', 'worktrees', 'feat')
    git(['worktree', 'add', '-q', '-b', 'task/feat', path], testProjectPath)
    for (const [dir, text] of [[path, 'mine'], [testProjectPath, 'theirs']]) {
      await writeFile(join(dir, 'base.md'), text)
      git(['commit', '-qam', text], dir)
    }
    expect(() => execFileSync('git', ['rebase', 'main'], { cwd: path, stdio: 'pipe' })).toThrow()
    const rebasing = { branch: 'task/feat', rebasing: true, dirty: true, ahead: 1, behind: 1 }
    expect(await fetchWorktrees()).toEqual([expect.not.objectContaining({ rebasing: true }), expect.objectContaining(rebasing)])

    git(['rebase', '--abort'], path)
    git(['checkout', '-q', '--detach'], path)
    expect((await fetchWorktrees())[1]).toMatchObject({ branch: '(detached)' })
    expect((await fetchWorktrees())[1]).not.toHaveProperty('rebasing')
  })

  it('lists primary + internal + external worktrees with status', async () => {
    // Linked worktree under .yaco/worktrees/
    git(['worktree', 'add', '-q', '-b', 'task/feat', join(testProjectPath, '.yaco', 'worktrees', 'feat')], testProjectPath)
    // Linked worktree OUTSIDE .yaco/worktrees/ (path identity must still list it)
    const extPath = join(externalParent, 'ext-wt')
    git(['worktree', 'add', '-q', '-b', 'ext', extPath], testProjectPath)
    // Put `ext` one commit ahead of main, then leave an untracked file (dirty).
    await writeFile(join(extPath, 'work.md'), 'work\n')
    git(['add', '-A'], extPath)
    git(['commit', '-qm', 'ext work'], extPath)
    await writeFile(join(extPath, 'dirty.md'), 'x\n')

    const wts = await fetchWorktrees()
    expect(wts).toHaveLength(3)

    const primary = wts.find(w => w.isPrimary)!
    expect(primary).toBeDefined()
    expect(sameRealpath(primary.id, testProjectPath)).toBe(true)
    expect(primary.dirty).toBe(false)

    const feat = wts.find(w => w.branch === 'task/feat')!
    expect(feat).toBeDefined()
    expect(feat.isPrimary).toBe(false)
    expect(feat.name).toBe('feat')
    expect(feat.dirty).toBe(false)
    expect(feat.ahead).toBe(0)
    expect(feat.behind).toBe(0)

    const ext = wts.find(w => w.branch === 'ext')!
    expect(ext).toBeDefined()
    expect(ext.isPrimary).toBe(false)
    expect(ext.name).toBe('ext-wt')                  // basename, not a .yaco/worktrees slug
    expect(ext.id.includes('/.yaco/worktrees/')).toBe(false) // genuinely outside .yaco/worktrees
    expect(sameRealpath(ext.id, extPath)).toBe(true)    // exact path identity through the route
    expect(ext.dirty).toBe(true)
    expect(ext.ahead).toBe(1)                           // one commit ahead of main, via the route
    expect(ext.behind).toBe(0)
  })

  const create = (body: unknown) => worktreeRoutes.request('/test-project', { method: 'POST', body: JSON.stringify(body) })

  it('makes a worktree that is in the list under the id of the answer, and says when it was there', async () => {
    const res = await create({ name: 'feat-a' })
    expect(res.status).toBe(200)
    const { id, reused } = await res.json()
    expect(reused).toBe(false)
    expect((await fetchWorktrees()).find(w => w.id === id)?.branch).toBe('task/feat-a')
    expect(await (await create({ name: 'feat-a' })).json()).toEqual({ id, reused: true })
    git(['branch', 'task/old'], testProjectPath)
    expect(await (await create({ name: 'old' })).json()).toMatchObject({ reused: true })
  })

  it('gives the reason when it makes no worktree', async () => {
    for (const name of ['Bad/Name', '--base=x', 5, undefined]) {
      const res = await create({ name })
      expect(res.status).toBe(400)
      expect((await res.json()).error).toMatch(/invalid/)
    }
    expect(await fetchWorktrees()).toHaveLength(1)
  })

  it('leaves out a worktree whose folder is gone, also a locked one', async () => {
    for (const name of ['gone', 'locked']) git(['worktree', 'add', '-q', '-b', name, join(externalParent, name)], testProjectPath)
    git(['worktree', 'lock', join(externalParent, 'locked')], testProjectPath)
    expect(await fetchWorktrees()).toHaveLength(3)
    await rm(externalParent, { recursive: true })
    expect((await fetchWorktrees()).map(w => w.branch)).toEqual(['main'])
  })

  it('does not write the index, so it never holds index.lock against a commit', async () => {
    const file = join(testProjectPath, 'base.md')
    await utimes(file, 1_000_000, 1_000_000) // stat differs, content does not: git wants to refresh
    const index = () => readFile(join(testProjectPath, '.git', 'index'))
    const before = await index()

    expect((await fetchWorktrees())[0].dirty).toBe(false)
    expect(before.equals(await index())).toBe(true)
  })

  it('answers many requests at once with at most two reads', async () => {
    const trace = join(externalParent, 'trace')
    vi.stubEnv('GIT_TRACE', trace)
    try {
      await Promise.all(Array.from({ length: 20 }, fetchWorktrees))
    } finally {
      vi.unstubAllEnvs()
    }
    const reads = (await readFile(trace, 'utf-8')).match(/built-in: git for-each-ref .*ahead-behind/g) ?? []
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.length).toBeLessThanOrEqual(2)
  })

  it('counts ahead/behind the same way for a branch worktree and a detached one', async () => {
    const branchPath = join(externalParent, 'on-branch')
    const detachedPath = join(externalParent, 'detached')
    git(['worktree', 'add', '-q', '-b', 'side', branchPath], testProjectPath)
    git(['worktree', 'add', '-q', '--detach', detachedPath], testProjectPath)
    // main moves on: both worktrees are now one commit behind.
    await writeFile(join(testProjectPath, 'next.md'), 'next\n')
    git(['add', '-A'], testProjectPath)
    git(['commit', '-qm', 'main moves'], testProjectPath)
    // Each worktree adds one commit of its own: one ahead.
    for (const dir of [branchPath, detachedPath]) {
      await writeFile(join(dir, 'own.md'), 'own\n')
      git(['add', '-A'], dir)
      git(['commit', '-qm', 'own work'], dir)
    }

    const wts = await fetchWorktrees()
    const side = wts.find(w => w.branch === 'side')!
    const detached = wts.find(w => w.branch === '(detached)')!
    expect({ ahead: side.ahead, behind: side.behind }).toEqual({ ahead: 1, behind: 1 })
    expect({ ahead: detached.ahead, behind: detached.behind }).toEqual({ ahead: 1, behind: 1 })
  })
})
