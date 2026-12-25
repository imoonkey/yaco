import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { chmod, mkdtemp, rm, mkdir, writeFile, readFile, utimes } from 'fs/promises'
import { existsSync, realpathSync, symlinkSync } from 'fs'
import { execFileSync } from 'child_process'
import { join } from 'path'
import { tmpdir } from 'os'

// Mock loadProjects to point a named project at our temp dir.
let testProjectPath: string
vi.mock('../../lib/projects', () => ({
  loadProjects: () => Promise.resolve([{ name: 'test-project', path: testProjectPath }]),
}))

const { gitRoutes } = await import('../git')
const { clearColocatedReposCache } = await import('../../lib/colocatedRepos')

function gitInit(dir: string) {
  execFileSync('git', ['init', '-q', dir])
  execFileSync('git', ['config', 'user.email', 'test@test'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'test'], { cwd: dir })
}
function commitAll(dir: string, msg = 'init') {
  execFileSync('git', ['add', '-A'], { cwd: dir })
  execFileSync('git', ['commit', '-qm', msg], { cwd: dir })
}

/** In-place colocated repo under the host, kept out of host git via info/exclude. */
async function makeColocatedRepo(name: string): Promise<string> {
  const dir = join(testProjectPath, name)
  await mkdir(dir, { recursive: true })
  gitInit(dir)
  await writeFile(join(dir, 'base.md'), 'base\n')
  commitAll(dir)
  await excludeFromHost(name)
  return dir
}
async function excludeFromHost(name: string) {
  const path = join(testProjectPath, '.git', 'info', 'exclude')
  const existing = existsSync(path) ? await readFile(path, 'utf-8') : ''
  await writeFile(path, `${existing}/${name}/\n`)
}

/** Break a repo's git while keeping `.git` present, so it stays detected as a
 *  colocated repo but its git commands fail. */
async function breakGit(dir: string) {
  await rm(join(dir, '.git'), { recursive: true, force: true })
  await writeFile(join(dir, '.git'), 'gitdir: /nonexistent-gitdir\n')
}

type StatusResponse = { changes: { path: string; status: string }[]; stale: boolean; stats?: { added: number; deleted: number } }
async function fetchStatus(query = ''): Promise<StatusResponse> {
  const res = await gitRoutes.request(`/test-project/status${query}`)
  expect(res.status).toBe(200)
  return res.json()
}

describe('GET /:project/status — a folder without git', () => {
  const none = { changes: [], stale: false, noRepo: true }
  beforeEach(async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'git-status-test-'))
    clearColocatedReposCache()
  })
  afterEach(() => rm(testProjectPath, { recursive: true, force: true }))

  it('is no repository, and a broken repository is stale', async () => {
    expect(await fetchStatus()).toEqual(none)
    await breakGit(testProjectPath)
    expect(await fetchStatus()).toEqual({ changes: [], stale: true })
  })

  it('drops the old changes when .git is removed, and keeps them as stale when the folder is gone', async () => {
    gitInit(testProjectPath)
    await writeFile(join(testProjectPath, 'f.txt'), 'x')
    const { changes } = await fetchStatus()
    expect(changes).toHaveLength(1)
    await rm(join(testProjectPath, '.git'), { recursive: true })
    expect(await fetchStatus()).toEqual(none)
    await rm(testProjectPath, { recursive: true })
    expect(await fetchStatus()).toEqual({ changes, stale: true })
  })

  it('shows the repositories inside it', async () => {
    const sub = join(testProjectPath, 'sub')
    await mkdir(sub)
    gitInit(sub)
    await writeFile(join(sub, 'f.txt'), 'x')
    expect(await fetchStatus()).toMatchObject({ changes: [{ path: 'sub/f.txt', status: 'U' }], stale: false })
  })
})

describe('GET /:project/status — colocated repos', () => {
  beforeEach(async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'git-status-test-'))
    gitInit(testProjectPath)
    clearColocatedReposCache()
  })
  afterEach(async () => {
    clearColocatedReposCache()
    await rm(testProjectPath, { recursive: true, force: true })
  })

  it('surfaces colocated changes as <repo>/<file> with correct status letters', async () => {
    const plan = await makeColocatedRepo('plan')
    await writeFile(join(plan, 'base.md'), 'base\nmore\n')      // modified tracked → M
    await writeFile(join(plan, 'untracked.md'), 'u')            // untracked → U
    await writeFile(join(plan, 'staged.md'), 's')
    execFileSync('git', ['add', 'staged.md'], { cwd: plan })    // staged add → A

    const { changes } = await fetchStatus()
    const byPath = Object.fromEntries(changes.map(c => [c.path, c.status]))
    expect(byPath['plan/base.md']).toBe('M')
    expect(byPath['plan/untracked.md']).toBe('U')
    expect(byPath['plan/staged.md']).toBe('A')
  })

  it('does not write the index, so it never holds index.lock against a commit', async () => {
    const file = join(testProjectPath, 'host.md')
    await writeFile(file, 'h\n')
    commitAll(testProjectPath)
    await utimes(file, 1_000_000, 1_000_000) // stat differs, content does not: git wants to refresh
    const index = () => readFile(join(testProjectPath, '.git', 'index'))
    const before = await index()

    expect((await fetchStatus()).changes).toEqual([])
    const diff = await gitRoutes.request('/test-project/diff?path=host.md')
    expect(diff.status).toBe(200)
    expect(before.equals(await index())).toBe(true)
  })

  it('leaves a host-only project unchanged', async () => {
    await writeFile(join(testProjectPath, 'host.md'), 'h\n')
    commitAll(testProjectPath)
    await writeFile(join(testProjectPath, 'host.md'), 'h\nmore\n')

    const res = await fetchStatus()
    expect(res.changes).toEqual([{ path: 'host.md', status: 'M' }])
    expect(res.stale).toBe(false)
    expect(res.stats).toBeDefined()
  })

  it('orders host changes first, then colocated repos sorted by prefix', async () => {
    await writeFile(join(testProjectPath, 'host.md'), 'h')
    const aaa = await makeColocatedRepo('aaa')
    const zzz = await makeColocatedRepo('zzz')
    await writeFile(join(aaa, 'a.md'), 'a')
    await writeFile(join(zzz, 'z.md'), 'z')

    const paths = (await fetchStatus()).changes.map(c => c.path)
    expect(paths.indexOf('host.md')).toBeLessThan(paths.indexOf('aaa/a.md'))
    expect(paths.indexOf('aaa/a.md')).toBeLessThan(paths.indexOf('zzz/z.md'))
  })

  it('sums stats across host and colocated repos when all fresh', async () => {
    await writeFile(join(testProjectPath, 'host.md'), 'h\n')
    const plan = await makeColocatedRepo('plan')
    commitAll(testProjectPath) // commits host.md AND records nothing about excluded plan
    await writeFile(join(testProjectPath, 'host.md'), 'h\nadded\n')   // +1 in host
    await writeFile(join(plan, 'base.md'), 'base\nadded\n')           // +1 in plan

    const res = await fetchStatus()
    expect(res.stale).toBe(false)
    expect(res.stats).toEqual({ added: 2, deleted: 0 })
  })

  it('degrades when a colocated repo git fails with no snapshot (host fresh, repo absent, stale)', async () => {
    await writeFile(join(testProjectPath, 'host.md'), 'h')
    // A dir with a broken .git FILE: detected as colocated, but git status fails.
    const broken = join(testProjectPath, 'plan')
    await mkdir(broken, { recursive: true })
    await writeFile(join(broken, '.git'), 'gitdir: /nonexistent-gitdir\n')
    await writeFile(join(broken, 'foo.md'), 'x')
    await excludeFromHost('plan')

    const res = await fetchStatus()
    expect(res.changes.some(c => c.path === 'host.md')).toBe(true)
    expect(res.changes.some(c => c.path.startsWith('plan/'))).toBe(false)
    expect(res.stale).toBe(true)
    expect(res.stats).toBeUndefined()
  })

  it('falls back to a stale colocated repo snapshot after it starts failing', async () => {
    const plan = await makeColocatedRepo('plan')
    await writeFile(join(plan, 'note.md'), 'n') // untracked → U

    // Poll 1: fresh — snapshot stored for plan.
    const first = await fetchStatus()
    expect(first.changes.some(c => c.path === 'plan/note.md')).toBe(true)
    expect(first.stale).toBe(false)

    // Break plan's git while keeping .git present (still detected; cache still warm).
    await breakGit(plan)

    // Poll 2: plan git fails → its last snapshot is returned, response is stale.
    const second = await fetchStatus()
    expect(second.changes.some(c => c.path === 'plan/note.md')).toBe(true)
    expect(second.stale).toBe(true)
    expect(second.stats).toBeUndefined()
  })

  it('falls back to the host last snapshot when the host git starts failing (state-table row 4)', async () => {
    await writeFile(join(testProjectPath, 'host.md'), 'h\n')
    commitAll(testProjectPath)
    await writeFile(join(testProjectPath, 'host.md'), 'h\nmore\n') // host change → M
    const plan = await makeColocatedRepo('plan')
    await writeFile(join(plan, 'note.md'), 'n')                    // colocated untracked → U

    // Poll 1: both fresh — snapshots stored for host and plan.
    const first = await fetchStatus()
    expect(first.changes.some(c => c.path === 'host.md')).toBe(true)
    expect(first.stale).toBe(false)

    // Host git starts failing; plan stays healthy.
    await breakGit(testProjectPath)

    // Poll 2: host returns its own last snapshot (stale), plan still fresh.
    const second = await fetchStatus()
    expect(second.changes.some(c => c.path === 'host.md')).toBe(true)
    expect(second.changes.some(c => c.path === 'plan/note.md')).toBe(true)
    expect(second.stale).toBe(true)
    expect(second.stats).toBeUndefined()
  })

  it('isolates a worktree: it shows its own changes, not the primary colocated repo', async () => {
    const plan = await makeColocatedRepo('plan')
    await writeFile(join(plan, 'note.md'), 'n')

    // Primary needs a commit before `git worktree add`.
    await writeFile(join(testProjectPath, 'host.md'), 'h\n')
    commitAll(testProjectPath)

    // A real linked worktree, addressed by abspath (the new ?worktree= contract).
    // `plan` is a colocated repo physically in the primary's working dir, so the
    // worktree checkout doesn't contain it — that's the isolation under test.
    const wt = join(testProjectPath, '.yaco', 'worktrees', 'wt')
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'task/wt', wt], { cwd: testProjectPath })
    await writeFile(join(wt, 'wt-only.md'), 'w')

    const primary = await fetchStatus()
    expect(primary.changes.some(c => c.path === 'plan/note.md')).toBe(true)

    const worktree = await fetchStatus(`?worktree=${encodeURIComponent(realpathSync(wt))}`)
    expect(worktree.changes.some(c => c.path === 'wt-only.md')).toBe(true)
    expect(worktree.changes.some(c => c.path.startsWith('plan/'))).toBe(false)
  })
})

describe('GET /:project/status — a merge with conflicts', () => {
  it('marks the files that both sides changed, and no others', async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'git-conflict-test-'))
    const git = (...args: string[]) => execFileSync('git', args, { cwd: testProjectPath, stdio: 'pipe' })
    const write = (name: string, text: string) => writeFile(join(testProjectPath, name), text)
    try {
      gitInit(testProjectPath)
      for (const name of ['both', 'gone']) await write(name, 'base\n')
      commitAll(testProjectPath)
      git('checkout', '-qb', 'side')
      await write('both', 'side\n')
      git('rm', '-q', 'gone')
      await write('new', 'side\n')
      commitAll(testProjectPath, 'side')
      git('checkout', '-q', '-')
      for (const name of ['both', 'gone', 'new']) await write(name, 'main\n')
      await write('fine', 'x\n')
      commitAll(testProjectPath, 'main')
      await write('fine', 'y\n')
      expect(() => git('merge', 'side')).toThrow()
      const { changes } = await (await gitRoutes.request('/test-project/status')).json() as StatusResponse
      expect(Object.fromEntries(changes.map(({ path, status }) => [path, status]))).toEqual({ both: 'C', gone: 'C', new: 'C', fine: 'M' })
    } finally {
      await rm(testProjectPath, { recursive: true, force: true })
    }
  })
})

describe('GET /:project/status — requests during a run', () => {
  const { PATH } = process.env
  let bin: string
  beforeEach(async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'git-status-test-'))
    bin = await mkdtemp(join(tmpdir(), 'git-status-bin-'))
    gitInit(testProjectPath)
    clearColocatedReposCache()
    // Git that has its answer, and gives it when `hold` is gone.
    const real = execFileSync('which', ['git'], { encoding: 'utf-8' }).trim()
    await writeFile(join(bin, 'git'), `#!/bin/sh
[ "$1" = status ] || exec '${real}' "$@"
'${real}' "$@" > '${bin}/answer'
echo run >> '${bin}/runs'
while [ -e '${bin}/hold' ]; do sleep 0.02; done
cat '${bin}/answer'
`)
    await chmod(join(bin, 'git'), 0o755)
    await writeFile(join(bin, 'hold'), '')
    process.env.PATH = `${bin}:${PATH}`
  })
  afterEach(async () => {
    process.env.PATH = PATH
    await rm(testProjectPath, { recursive: true, force: true })
    await rm(bin, { recursive: true, force: true })
  })

  it('show the change that came before them, and share one more run', async () => {
    const early = fetchStatus()
    await vi.waitFor(() => expect(existsSync(join(bin, 'runs'))).toBe(true))
    await writeFile(join(testProjectPath, 'late.txt'), 'x')
    const later = [fetchStatus(), fetchStatus(), fetchStatus()]
    await new Promise(resolve => setTimeout(resolve, 50)) // The requests reach the route.
    await rm(join(bin, 'hold'))
    expect((await early).changes).toEqual([])
    for (const { changes } of await Promise.all(later)) expect(changes).toEqual([{ path: 'late.txt', status: 'U' }])
    expect(await readFile(join(bin, 'runs'), 'utf-8')).toBe('run\nrun\n')
  })
})

describe('a project that is a folder of a repository', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'git-status-test-'))
    gitInit(root)
    testProjectPath = join(root, 'pkg')
    await mkdir(join(testProjectPath, 'sub'), { recursive: true })
    await writeFile(join(root, 'top.txt'), 'top\n')
    await writeFile(join(testProjectPath, 'sub', 'f.txt'), 'one\n')
    commitAll(root)
    await writeFile(join(root, 'top.txt'), 'other\n')
    await writeFile(join(testProjectPath, 'sub', 'f.txt'), 'one\ntwo\n')
    clearColocatedReposCache()
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  it('has only its own changes, by its own paths, and their diff', async () => {
    expect(await fetchStatus()).toEqual({ changes: [{ path: 'sub/f.txt', status: 'M' }], stale: false, stats: { added: 1, deleted: 0 } })
    const diff = await gitRoutes.request('/test-project/diff?path=sub/f.txt')
    expect((await diff.json()).diff).toContain('+two')
  })

  it('has its files also when all of it is new', async () => {
    testProjectPath = join(root, 'fresh')
    await mkdir(join(testProjectPath, 'sub'), { recursive: true })
    await writeFile(join(testProjectPath, 'sub', 'a.txt'), 'a\n')
    expect((await fetchStatus()).changes).toEqual([{ path: 'sub/a.txt', status: 'U' }])
  })

  it('compares only its own files', async () => {
    commitAll(root, 'next')
    const res = await gitRoutes.request('/test-project/compare?base=HEAD~1&compare=HEAD')
    expect(await res.json()).toMatchObject({ base: 'HEAD~1', files: [{ path: 'sub/f.txt', status: 'M' }], stats: { added: 1, deleted: 0 } })
  })

  it('is the same through a link', async () => {
    const link = `${root}-link`
    symlinkSync(testProjectPath, link)
    testProjectPath = link
    try {
      expect((await fetchStatus()).changes).toEqual([{ path: 'sub/f.txt', status: 'M' }])
    } finally {
      await rm(link)
    }
  })
})
