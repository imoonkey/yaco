import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'fs'
import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import ignore from 'ignore'
import { isAbsolute, join, relative, sep } from 'path'
import { setTimeout as sleep } from 'timers/promises'

const mock = vi.hoisted(() => ({
  sessionsDir: `${process.env.TMPDIR?.replace(/\/$/, '') || '/tmp'}/workflow-project-watcher-sessions-${process.pid}`,
  projects: [] as { name: string; path: string }[],
  emitCalls: [] as string[],
  signals: [] as { channel: string; scopes?: { project: string; worktree?: string }[] }[],
}))

vi.mock('../constants', () => ({
  AGENT_SESSIONS_DIR: mock.sessionsDir,
}))

vi.mock('../gitignore', () => ({
  getProjectGitignore: vi.fn(async () => null),
  clearGitignoreCache: vi.fn(),
}))

vi.mock('../notify', () => ({
  emitRefresh: (channel: string, scopes?: { project: string; worktree?: string }[]) => {
    mock.emitCalls.push(channel)
    mock.signals.push({ channel, scopes })
  },
}))

vi.mock('../projects', () => ({
  loadProjects: vi.fn(async () => mock.projects),
}))

vi.mock('../worktree', () => ({ forgetDirty: vi.fn() }))
const limit = vi.hoisted(() => ({ reached: false }))
vi.mock('../tree-watcher', async (importOriginal) => {
  const { watchTree } = await importOriginal<typeof import('../tree-watcher')>()
  return { watchTree: (...args: Parameters<typeof watchTree>) => ({ ...watchTree(...args), isComplete: () => !limit.reached }) }
})
vi.mock('../session-reconciler', () => ({ endReconcilerRest: vi.fn() }))

vi.mock('../agent', () => ({
  isPathDescendantOrEqual: (candidatePath: string, rootPath: string) => {
    const candidate = candidatePath.replace(/[\\/]+$/, '')
    const root = rootPath.replace(/[\\/]+$/, '')
    const rel = relative(root, candidate)
    return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
  },
}))

// The watcher notifies the attention engine on session/task changes; stub the
// triggers so the watcher tests don't construct the real fs-backed engine.
vi.mock('../attention-runtime', () => ({
  notifyAttentionSessionChange: vi.fn(),
  notifyAttentionTaskChange: vi.fn(),
}))

import { notifyAttentionSessionChange, notifyAttentionTaskChange } from '../attention-runtime'
import { forgetDirty } from '../worktree'
import { endReconcilerRest } from '../session-reconciler'
import { clearGitignoreCache, getProjectGitignore } from '../gitignore'
import {
  ensureWorktreeWatched,
  NO_WATCH_SIGNAL_MS,
  showWorktrees,
  startProjectWatchers,
  stopProjectWatchers,
  unwatchProject,
  hardVerdict,
  __watchedWorktreesForTests,
} from '../project-watcher'

const yacoHome = mkdtempSync(join(tmpdir(), 'workflow-project-watcher-home-'))
process.env.YACO_HOME = yacoHome
afterAll(() => rmSync(yacoHome, { recursive: true, force: true }))

function writeSession(handle: string, sessionPath: string): void {
  writeFileSync(join(mock.sessionsDir, `${handle}.json`), JSON.stringify({
    handle,
    provider: 'codex',
    sessionPath,
    pid: 123,
    sessionId: '',
    status: 'idle',
    createdAt: '2026-05-15T00:00:00.000Z',
  }))
}

/** macOS loses a change in the first moments of a watch. */
async function startWatching(projects: typeof mock.projects): Promise<void> {
  await startProjectWatchers(projects)
  if (process.platform === 'darwin') await new Promise(resolve => setTimeout(resolve, 300))
}

describe('project-watcher agent session refreshes', () => {
  let projectDir: string

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), 'workflow-project-watcher-'))
    rmSync(mock.sessionsDir, { recursive: true, force: true })
    mkdirSync(mock.sessionsDir, { recursive: true })
    mock.projects = [{ name: 'project', path: projectDir }]
    mock.emitCalls = []
  })

  afterEach(() => {
    stopProjectWatchers()
    rmSync(mock.sessionsDir, { recursive: true, force: true })
    rmSync(projectDir, { recursive: true, force: true })
  })

  it('emits sessions refresh when an agent session state file is created', async () => {
    await startWatching(mock.projects)

    writeSession('created-session', projectDir)

    await vi.waitFor(() => {
      expect(mock.emitCalls).toContain('sessions')
    }, { timeout: 2000 })
  })

  it('signals a task change in a project that ignores .yaco/', async () => {
    vi.mocked(getProjectGitignore).mockResolvedValueOnce(ignore().add('.yaco/'))
    const tasksDir = join(projectDir, '.yaco/plan/tasks/inbox')
    mkdirSync(tasksDir, { recursive: true })
    mkdirSync(join(projectDir, '.yaco/cache'))
    await startWatching(mock.projects)
    vi.mocked(notifyAttentionTaskChange).mockClear()
    mock.emitCalls = []
    writeFileSync(join(projectDir, '.yaco/cache/a'), '')
    await sleep(400)
    expect(mock.emitCalls).not.toContain('filetree')
    writeFileSync(join(tasksDir, 'tasks.json'), '{}')
    await vi.waitFor(() => expect(mock.emitCalls).toContain('tasks'))
    expect(notifyAttentionTaskChange).toHaveBeenCalled()
  })

  it('emits sessions refresh for a session in no project', async () => {
    await startProjectWatchers([{ name: 'project', path: projectDir }])
    await vi.waitFor(() => expect(mock.emitCalls).toContain('sessions'))
    mock.emitCalls.length = 0
    writeSession('child-elsewhere', '/no/project')
    await vi.waitFor(() => expect(mock.emitCalls).toContain('sessions'))
  })

  it('gives no signal for a write of an equal state, and one for the next change', async () => {
    const write = (status: string) => {
      const file = join(mock.sessionsDir, 'busy.json')
      writeFileSync(`${file}.tmp`, JSON.stringify({ handle: 'busy', status }))
      renameSync(`${file}.tmp`, file)
    }
    await startWatching([])
    write('processing')
    await vi.waitFor(() => expect(notifyAttentionSessionChange).toHaveBeenCalled())
    await sleep(400)
    mock.emitCalls = []
    vi.mocked(notifyAttentionSessionChange).mockClear()
    vi.mocked(endReconcilerRest).mockClear()

    write('processing')
    await sleep(400)
    expect(mock.emitCalls).not.toContain('sessions')
    expect(notifyAttentionSessionChange).not.toHaveBeenCalled()
    expect(endReconcilerRest).not.toHaveBeenCalled()

    write('idle')
    await vi.waitFor(() => expect(mock.emitCalls).toContain('sessions'))
    expect(notifyAttentionSessionChange).toHaveBeenCalled()
    expect(endReconcilerRest).toHaveBeenCalled()
  })

  it('emits sessions refresh when a primed agent session state file is deleted', async () => {
    writeSession('deleted-session', projectDir)
    await startWatching(mock.projects)
    mock.emitCalls = []

    rmSync(join(mock.sessionsDir, 'deleted-session.json'))

    await vi.waitFor(() => {
      expect(mock.emitCalls).toContain('sessions')
    }, { timeout: 2000 })
  })

  it('arms the sessions watcher even when the dir is absent at startup (R3 re-arm)', async () => {
    // Start with NO sessions dir — the watcher must poll-until-exists then arm,
    // otherwise the change-driven engine has a cold-start blind spot.
    rmSync(mock.sessionsDir, { recursive: true, force: true })
    await startProjectWatchers(mock.projects)

    // Dir created late (as the agent runtime would on first session).
    mkdirSync(mock.sessionsDir, { recursive: true })
    writeSession('late-session', projectDir)

    await vi.waitFor(() => {
      expect(mock.emitCalls).toContain('sessions')
    }, { timeout: 3000 })
  })

  it('emits a projects refresh each time a rename replaces projects.json', async () => {
    vi.mocked(notifyAttentionTaskChange).mockClear()
    vi.stubEnv('YACO_HOME', projectDir)
    try {
      await startWatching([])
      for (const round of [1, 2]) {
        mock.emitCalls = []
        writeFileSync(join(projectDir, 'projects.json.tmp'), `[${round}]`)
        renameSync(join(projectDir, 'projects.json.tmp'), join(projectDir, 'projects.json'))
        await vi.waitFor(() => expect(mock.emitCalls).toContain('projects'), { timeout: 2000 })
      }
    } finally {
      vi.unstubAllEnvs()
    }
    expect(notifyAttentionTaskChange).toHaveBeenCalled()
  })

  it('emits a dedicated tasks refresh when a .yaco/plan/tasks file changes', async () => {
    // Pre-create the task dir so the recursive watch already covers it (avoids a
    // new-subdir watch race), then start the watcher and write the task file.
    const tasksDir = join(projectDir, '.yaco', 'plan', 'tasks', 'inbox')
    mkdirSync(tasksDir, { recursive: true })
    await startWatching(mock.projects)

    writeFileSync(join(tasksDir, 'tasks.json'), '{}')

    await vi.waitFor(() => {
      expect(mock.emitCalls).toContain('tasks')
    }, { timeout: 2000 })
  })

  it.each([
    ['.yaco/plan/tasks/inbox', 'tasks'],
    ['.yaco/plan/tasks/release-v0.1', 'tasks'],
    ['.yaco/plan', 'tasks'],
    ['.yaco/worktrees', 'worktrees'],
  ])('emits a refresh when %s moves away', async (folder, channel) => {
    mkdirSync(join(projectDir, '.yaco/plan/tasks/inbox'), { recursive: true })
    mkdirSync(join(projectDir, '.yaco/plan/tasks/release-v0.1'))
    mkdirSync(join(projectDir, '.yaco/worktrees/wt'), { recursive: true })
    writeFileSync(join(projectDir, '.yaco/plan/tasks/inbox/tasks.json'), '{}')
    await startProjectWatchers(mock.projects)
    mock.emitCalls = []
    renameSync(join(projectDir, folder), join(projectDir, 'away'))
    await vi.waitFor(() => expect(mock.emitCalls).toContain(channel), { timeout: 2000 })
  })

  it('emits one refresh for a short burst, and does not wait for the end of steady writes', async () => {
    await startProjectWatchers(mock.projects)
    const signals = (): number => mock.emitCalls.filter(channel => channel === 'filetree').length
    const writeFor = async (ms: number): Promise<void> => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) writeFileSync(join(projectDir, 'file'), 'x')
    }

    await writeFor(200)
    await sleep(500)
    expect(signals()).toBe(1)

    await writeFor(1500)
    expect(signals()).toBeGreaterThan(1)
  })

  it('emits no tasks refresh for the lock of a task file', async () => {
    const lock = join(projectDir, '.yaco/plan/tasks/inbox/tasks.json.lock.d')
    mkdirSync(join(projectDir, '.yaco/plan/tasks/inbox'), { recursive: true })
    await startProjectWatchers(mock.projects)
    await sleep(400) // FSEvents reports changes from just before the start
    mock.emitCalls = []
    mkdirSync(lock)
    writeFileSync(join(lock, 'owner'), '1')
    await vi.waitFor(() => expect(mock.emitCalls).toContain('filetree'), { timeout: 2000 })
    expect(mock.emitCalls).not.toContain('tasks')
  })
})


describe('hardVerdict (watch-prune rules)', () => {
  it('prunes node_modules at any depth', () => {
    expect(hardVerdict('node_modules')).toBe(true)
    expect(hardVerdict('a/b/node_modules/pkg')).toBe(true)
    expect(hardVerdict('.yaco/worktrees/wt/node_modules/pkg')).toBe(true)
  })

  it('prunes high-volume runtime log subtrees at any depth', () => {
    expect(hardVerdict('logs')).toBeUndefined()
    expect(hardVerdict('logs/app.log')).toBeUndefined()
    expect(hardVerdict('logs/traffic/meta.json')).toBe(true)
    expect(hardVerdict('cproxy/logs/usage/ledger.ndjson')).toBe(true)
    expect(hardVerdict('a/logs/archive/logs/traffic/request.json')).toBe(true)
  })

  it('keeps .git metadata but prunes objects/, logs/, and transient index locks', () => {
    expect(hardVerdict('.git')).toBe(false)
    expect(hardVerdict('.git/HEAD')).toBe(false)
    expect(hardVerdict('.git/refs/heads/main')).toBe(false)
    expect(hardVerdict('.git/index.lock')).toBe(true)
    expect(hardVerdict('.git/worktrees/wt/index.lock')).toBe(true)
    expect(hardVerdict('.git/objects/ab/cd')).toBe(true)
    expect(hardVerdict('.git/logs/HEAD')).toBe(true)
  })

  it('keeps worktree roots but prunes their contents, which are watched on demand', () => {
    expect(hardVerdict('.yaco/worktrees')).toBe(false)
    expect(hardVerdict('.yaco/worktrees/wt')).toBe(false)
    expect(hardVerdict('.yaco/worktrees/wt/src/app.ts')).toBe(true)
    expect(hardVerdict('.yaco/worktrees/wt/logs/traffic/request.json')).toBe(true)
  })

  it('keeps the tasks and the folders above them', () => {
    for (const rel of ['.yaco', '.yaco/plan', '.yaco/plan/tasks', '.yaco/plan/tasks/x.json']) expect(hardVerdict(rel)).toBe(false)
  })

  it('leaves the lock of the tasks and a repository below the root to the gitignore check', () => {
    for (const rel of ['.yaco/plan/tasks/.lock.d', '.yaco/plan/tasks/.lock.d/owner', '.yaco/plan/.git', '.yaco/plan/.git/HEAD']) expect(hardVerdict(rel)).toBeUndefined()
  })

  it('defers everything else to the gitignore check', () => {
    expect(hardVerdict('src/index.ts')).toBeUndefined()
    expect(hardVerdict('dist')).toBeUndefined()
    expect(hardVerdict('.yaco/plan/notes.md')).toBeUndefined()
  })
})

describe('ensureWorktreeWatched', () => {
  let root: string

  async function makeWorktree(slug: string): Promise<string> {
    const path = join(root, slug)
    mkdirSync(join(path, 'src'), { recursive: true })
    writeFileSync(join(path, 'src', 'app.ts'), 'export {}')
    await ensureWorktreeWatched(path, { project: 'p', worktree: path })
    return path
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'workflow-worktree-watch-'))
    mock.projects = []
    mock.emitCalls = []
  })

  afterEach(() => {
    stopProjectWatchers()
    rmSync(root, { recursive: true, force: true })
  })

  it('evicts the least-recently-used checkout past the cap', async () => {
    const a = await makeWorktree('a')
    const b = await makeWorktree('b')
    const c = await makeWorktree('c')
    expect(__watchedWorktreesForTests()).toEqual([a, b, c])

    // Re-viewing `a` makes `b` the least-recently-used, so a fourth checkout
    // must evict `b` — not `a`, which the cap-order alone would have dropped.
    await ensureWorktreeWatched(a, { project: 'p', worktree: a })
    const d = await makeWorktree('d')

    expect(__watchedWorktreesForTests()).toEqual([c, a, d])
  })

  it('forgets the ignore results of a checkout that it evicts', async () => {
    const [a, b] = [await makeWorktree('a'), await makeWorktree('b')]
    await makeWorktree('c')
    vi.mocked(clearGitignoreCache).mockClear()
    await makeWorktree('d')

    expect(clearGitignoreCache).toHaveBeenCalledWith(a)
    expect(clearGitignoreCache).not.toHaveBeenCalledWith(b)
  })

  it('keeps each checkout that a page shows, and the three newest of the others', async () => {
    const [page, other] = [{}, {}]
    const paths = [await makeWorktree('a'), await makeWorktree('b')]
    const [a, b] = paths
    showWorktrees(page, paths.map(worktree => ({ project: 'p', worktree })))
    showWorktrees(other, [{ project: 'p', worktree: a }])
    for (const slug of ['c', 'd', 'e', 'f']) paths.push(await makeWorktree(slug))
    expect(__watchedWorktreesForTests()).toEqual([a, b, ...paths.slice(3)])

    mock.emitCalls = []
    writeFileSync(join(a, 'src', 'app.ts'), 'export const x = 1')
    await vi.waitFor(() => expect(mock.emitCalls).toContain('filetree'), { timeout: 2000 })

    showWorktrees(page, [])
    await vi.waitFor(() => expect(__watchedWorktreesForTests()).toEqual([a, ...paths.slice(3)]))
    showWorktrees(other, [])
    await vi.waitFor(() => expect(__watchedWorktreesForTests()).toEqual(paths.slice(3)))
  })

  it('keeps the watch of a worktree when the project of the same folder is removed', async () => {
    const a = await makeWorktree('a')
    showWorktrees({}, [{ project: 'p', worktree: a }])
    unwatchProject(a)
    mock.signals = []
    writeFileSync(join(a, 'src', 'app.ts'), 'export const x = 1')
    await vi.waitFor(() => expect(mock.signals).toContainEqual({ channel: 'filetree', scopes: [{ project: 'p', worktree: a }] }), { timeout: 2000 })
  })

  it('leaves no watch of a checkout that later requests closed before it was set', async () => {
    const paths = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(slug => join(root, slug))
    for (const path of paths) mkdirSync(path)
    await Promise.all(paths.map(path => ensureWorktreeWatched(path, { project: 'p', worktree: path })))
    await sleep(400)
    mock.emitCalls = []
    for (const path of paths.slice(0, 4)) writeFileSync(join(path, 'file'), 'x')
    await sleep(400)
    expect(mock.emitCalls).toEqual([])
  })

  it('signals from time to time for a checkout with folders that have no watch', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      await startProjectWatchers([])
      const path = await makeWorktree('a')
      const scopes = [{ project: 'p', worktree: path }]
      mock.signals = []
      vi.advanceTimersByTime(NO_WATCH_SIGNAL_MS)
      await sleep(20)
      expect(mock.signals.filter(s => s.scopes)).toEqual([])
      limit.reached = true
      vi.mocked(notifyAttentionTaskChange).mockClear()
      vi.advanceTimersByTime(NO_WATCH_SIGNAL_MS)
      await vi.waitFor(() => expect(mock.signals.filter(s => s.scopes)).toEqual(['filetree', 'git', 'tasks'].map(channel => ({ channel, scopes }))))
      expect(notifyAttentionTaskChange).toHaveBeenCalledOnce()
    } finally {
      limit.reached = false
      vi.useRealTimers()
    }
  })

  it('never evicts a registered project that shares the path', async () => {
    const a = await makeWorktree('a')
    mock.projects = [{ name: 'a', path: a }]
    await makeWorktree('b')
    await makeWorktree('c')
    await makeWorktree('d')

    // `a` leaves the on-demand queue, but its watcher belongs to the registered
    // project for the whole session, so writes there must still emit.
    expect(__watchedWorktreesForTests()).not.toContain(a)
    mock.emitCalls = []
    writeFileSync(join(a, 'src', 'app.ts'), 'export const x = 1')

    await vi.waitFor(() => {
      expect(mock.emitCalls).toContain('filetree')
    }, { timeout: 2000 })
  })
})

describe('the scope of a signal', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'workflow-scope-'))
    for (const dir of ['a/.git/worktrees/b', 'b', 'c']) mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, 'b/.git'), `gitdir: ${join(root, 'a/.git/worktrees/b')}\n`)
    mock.projects = ['a', 'b', 'c'].map(name => ({ name, path: join(root, name) }))
    if (process.platform === 'darwin') await sleep(400) // FSEvents reports changes from just before the start
  })
  afterEach(() => {
    stopProjectWatchers()
    rmSync(root, { recursive: true, force: true })
  })

  async function scopesAfter(channel: string, file: string): Promise<unknown> {
    mock.signals = []
    writeFileSync(join(root, file), 'x')
    return vi.waitFor(() => {
      const signal = mock.signals.find(s => s.channel === channel)
      expect(signal).toBeDefined()
      return signal!.scopes
    }, { timeout: 2000 })
  }

  it('names the project, and with git data also the projects that use it', async () => {
    await startProjectWatchers(mock.projects)
    expect(await scopesAfter('filetree', 'c/file')).toEqual([{ project: 'c' }])
    expect(await scopesAfter('git', 'a/.git/HEAD')).toEqual([{ project: 'a' }, { project: 'b' }])
  })

  it('comes after the dirty flag of the changed checkout is dropped, and of no other', async () => {
    await startProjectWatchers(mock.projects)
    vi.mocked(forgetDirty).mockClear()
    await scopesAfter('filetree', 'c/file')
    expect(new Set(vi.mocked(forgetDirty).mock.calls.flat())).toEqual(new Set([join(root, 'c')]))
  })

  it('of git data also drops the dirty flags of the checkouts that use it: a commit changes no file of theirs', async () => {
    await startProjectWatchers(mock.projects)
    vi.mocked(forgetDirty).mockClear()
    await scopesAfter('git', 'a/.git/worktrees/b/index')
    expect(new Set(vi.mocked(forgetDirty).mock.calls.flat())).toEqual(new Set([join(root, 'a'), join(root, 'b')]))
  })

  it('is also about the worktrees when a branch moves, also of a worktree that nobody watches', async () => {
    mkdirSync(join(root, 'a/.git/worktrees/idle'))
    mkdirSync(join(root, 'a/.git/refs/heads/task'), { recursive: true })
    writeFileSync(join(root, 'a/.git/worktrees/idle/gitdir'), `${join(root, 'idle/.git')}\n`)
    await startProjectWatchers([mock.projects[0]])
    if (process.platform === 'darwin') await sleep(400)
    mock.signals = []
    vi.mocked(forgetDirty).mockClear()
    await scopesAfter('git', 'a/.git/worktrees/idle/index')
    await vi.waitFor(() => expect(vi.mocked(forgetDirty).mock.calls.flat()).toContain(join(root, 'idle')), { timeout: 2000 })
    expect(mock.signals.map(s => s.channel)).not.toContain('worktrees')
    for (const file of ['refs/heads/task/idle', 'worktrees/idle/HEAD']) {
      expect(await scopesAfter('worktrees', `a/.git/${file}`)).toEqual([{ project: 'a' }])
      await vi.waitFor(() => expect(mock.signals.map(s => s.channel)).toContain('tasks'), { timeout: 2000 })
    }
  })

  it('names the worktree as the page sent it, and the project of the same folder', async () => {
    await startProjectWatchers(mock.projects)
    await ensureWorktreeWatched(join(root, 'c'), { project: 'a', worktree: '/link/c' })
    expect(await scopesAfter('filetree', 'c/file')).toEqual([{ project: 'c' }, { project: 'a', worktree: '/link/c' }])
  })

  it('gives one signal for each project that changes at the same time', async () => {
    await startProjectWatchers(mock.projects)
    writeFileSync(join(root, 'a/file'), 'x')
    expect(await scopesAfter('filetree', 'c/file')).toBeDefined()
    await vi.waitFor(() => expect(mock.signals.filter(s => s.channel === 'filetree').map(s => s.scopes![0].project).sort())
      .toEqual(['a', 'c']), { timeout: 2000 })
  })

  it('names a project around the checkout, but not the primary of a worktree in its container', async () => {
    for (const dir of ['c/sub', 'c/.yaco/worktrees/w']) mkdirSync(join(root, dir), { recursive: true })
    mock.projects.push({ name: 'sub', path: join(root, 'c/sub') })
    const w = join(root, 'c/.yaco/worktrees/w')
    await ensureWorktreeWatched(w, { project: 'c', worktree: w })
    expect(await scopesAfter('filetree', 'c/.yaco/worktrees/w/f')).toEqual([{ project: 'c', worktree: w }])
    await ensureWorktreeWatched(join(root, 'c/sub'), { project: 'x', worktree: 'x' })
    expect(await scopesAfter('filetree', 'c/sub/f')).toEqual([{ project: 'c' }, { project: 'sub' }, { project: 'x', worktree: 'x' }])
  })

  it('refreshes once a worktree that gets its watch after the page read it', async () => {
    const path = join(root, 'c')
    mock.signals = []
    await ensureWorktreeWatched(path, { project: 'p', worktree: path })
    await ensureWorktreeWatched(path, { project: 'p', worktree: path })
    expect(mock.signals.map(s => s.channel)).toEqual(['filetree', 'git'])
  })

  it('names the project when its worktrees folder moves away', async () => {
    mkdirSync(join(root, 'c/.yaco/worktrees/wt'), { recursive: true })
    await startProjectWatchers(mock.projects)
    if (process.platform === 'darwin') await sleep(400)
    mock.signals = []
    renameSync(join(root, 'c/.yaco/worktrees'), join(root, 'c/away'))
    await vi.waitFor(() => expect(mock.signals).toContainEqual({ channel: 'worktrees', scopes: [{ project: 'c' }] }), { timeout: 2000 })
  })

  it('bounds the refreshes of pages that close the watches of each other', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    try {
      const paths = ['w1', 'w2', 'w3', 'w4'].map(name => join(root, name))
      for (const path of paths) mkdirSync(path)
      mock.signals = []
      const ofFirst = (): number => mock.signals.filter(s => s.channel === 'filetree' && s.scopes?.[0]?.worktree === paths[0]).length
      for (const path of [...paths, ...paths, paths[0]]) await ensureWorktreeWatched(path, { project: 'p', worktree: path })
      expect(ofFirst()).toBe(1)
      await vi.advanceTimersByTimeAsync(5_000)
      await vi.waitFor(() => expect(ofFirst()).toBe(2))
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the worktree of the page when the folder is made again', async () => {
    const path = join(root, 'c')
    const scope = { project: 'a', worktree: path }
    await startProjectWatchers(mock.projects)
    await ensureWorktreeWatched(path, scope)
    rmSync(path, { recursive: true })
    mkdirSync(path)
    mock.signals = []
    await ensureWorktreeWatched(path, scope)
    expect(mock.signals).toContainEqual({ channel: 'filetree', scopes: [{ project: 'c' }, scope] })
  })

  // Each refresh makes the page send a request, and each request tries the watch again.
  it.runIf(process.platform === 'linux' && process.getuid?.() !== 0)('sends no refresh for a worktree that gets no watch', async () => {
    const path = join(root, 'c')
    chmodSync(path, 0o000)
    try {
      mock.signals = []
      await ensureWorktreeWatched(path, { project: 'p', worktree: path })
      expect(mock.signals).toEqual([])
    } finally {
      chmodSync(path, 0o755)
    }
    await ensureWorktreeWatched(path, { project: 'p', worktree: path })
    expect(mock.signals.map(s => s.channel)).toEqual(['filetree', 'git'])
  })

  it('follows a project that the CLI adds or removes', async () => {
    const [a, b, c] = mock.projects
    vi.stubEnv('YACO_HOME', join(root, 'home'))
    try {
      mock.projects = [a, b]
      await startProjectWatchers(mock.projects)
      mock.projects = [a, c]
      mock.signals = []
      writeFileSync(join(root, 'home/projects.json'), '[]')
      await vi.waitFor(() => expect(mock.signals).toContainEqual({ channel: 'filetree', scopes: [{ project: 'c' }] }), { timeout: 2000 })
      expect(await scopesAfter('filetree', 'c/file')).toEqual([{ project: 'c' }])
      mock.signals = []
      writeFileSync(join(root, 'b/file'), 'x')
      await new Promise(resolve => setTimeout(resolve, 500))
      expect(mock.signals.filter(s => s.channel === 'filetree')).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('a worktree made again at the same path', () => {
  it('is watched again', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workflow-worktree-again-'))
    const path = join(root, 'wt')
    mock.projects = []
    try {
      mkdirSync(path)
      await ensureWorktreeWatched(path, { project: 'p', worktree: path })
      rmSync(path, { recursive: true })
      mkdirSync(path)
      await ensureWorktreeWatched(path, { project: 'p', worktree: path })
      await sleep(400) // the signal of the delete
      mock.emitCalls = []
      writeFileSync(join(path, 'file'), 'x')
      await vi.waitFor(() => expect(mock.emitCalls).toContain('filetree'), { timeout: 2000 })
    } finally {
      stopProjectWatchers()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
