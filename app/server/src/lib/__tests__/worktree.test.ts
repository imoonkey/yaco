import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const execFileMock = vi.hoisted(() => vi.fn())
const existsSyncMock = vi.hoisted(() => vi.fn())
const readFileSyncMock = vi.hoisted(() => vi.fn())
const realpathSyncMock = vi.hoisted(() => vi.fn())

vi.mock('child_process', () => ({ execFile: execFileMock }))
vi.mock('fs', () => ({
  existsSync: existsSyncMock,
  lstatSync: () => undefined,
  statSync: () => undefined,
  readFileSync: readFileSyncMock,
  realpathSync: realpathSyncMock,
}))

import {
  extractWorktreeSlug,
  forgetDirty,
  getWorktreeStatuses,
  listRegisteredWorktrees,
  worktreeStatuses,
} from '../worktree'

beforeEach(() => {
  vi.clearAllMocks()
  // Default: realpathSync returns its input (no symlink resolution needed)
  realpathSyncMock.mockImplementation((p: string) => p)
  readFileSyncMock.mockImplementation(() => {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  })
})

// --- extractWorktreeSlug ---

describe('extractWorktreeSlug', () => {
  it('extracts slug from Unix-style path', () => {
    expect(extractWorktreeSlug('/home/user/project/sandboxes/fix-login', '/home/user/project/sandboxes')).toBe('fix-login')
  })

  it('extracts slug from nested worktree path', () => {
    expect(extractWorktreeSlug('/project/worktrees/my-task/src/index.ts', '/project/worktrees')).toBe('my-task')
  })

  it('extracts slug from Windows-style backslash path', () => {
    expect(extractWorktreeSlug('C:\\Users\\dev\\project\\boxes\\feat-auth', 'C:\\Users\\dev\\project\\boxes')).toBe('feat-auth')
  })

  it('returns undefined for non-worktree path', () => {
    expect(extractWorktreeSlug('/home/user/project/src/main.ts', '/home/user/project/boxes')).toBeUndefined()
  })

  it('returns undefined for path containing worktrees without dot prefix', () => {
    expect(extractWorktreeSlug('/project/worktrees/slug', '/project/boxes')).toBeUndefined()
  })

  it('handles path ending at slug with trailing slash', () => {
    expect(extractWorktreeSlug('/project/boxes/slug/', '/project/boxes/')).toBe('slug')
  })
})

// --- getWorktreeStatuses of one task ---

describe('getWorktreeStatuses of one task', () => {
  const statusOf = async (project: string, slug: string) =>
    (await getWorktreeStatuses(project, { task: { worktree: slug } })).get(slug)!

  it('returns inactive status when worktree directory does not exist', async () => {
    existsSyncMock.mockReturnValue(false)
    execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: unknown, cb: Function) => cb(null, '', ''))

    const result = await statusOf('/gone', 'my-task')

    expect(result).toEqual({
      active: false,
      dirty: false,
      branch: 'task/my-task',
      ahead: 0,
      behind: 0,
    })
  })

  it('returns inactive when directory exists but is not a registered worktree', async () => {
    existsSyncMock.mockReturnValue(true)
    execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: Function) => {
      if (args[0] === 'worktree') {
        // git worktree list output does NOT include the leftover path
        cb(null, 'worktree /project\nHEAD abc\nbranch refs/heads/main\n\n', '')
      } else cb(new Error('no main'))
    })

    const result = await statusOf('/project', 'leftover')

    expect(result).toEqual({
      active: false,
      dirty: false,
      branch: 'task/leftover',
      ahead: 0,
      behind: 0,
    })
  })

  it('returns active clean status with ahead/behind counts', async () => {
    existsSyncMock.mockReturnValue(true)
    execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: Function) => {
      if (args[0] === 'worktree') {
        cb(null, 'worktree /project\nHEAD abc\n\nworktree /project/.yaco/worktrees/feat\nHEAD def\n\n', '')
      } else if (args[0] === 'status') cb(null, '', '')
      else if (args[0] === 'rev-list') cb(null, '2\t5\n', '')
      else cb(new Error('no main'))
    })

    const result = await statusOf('/project', 'feat')

    expect(result).toEqual({
      active: true,
      dirty: false,
      branch: 'task/feat',
      ahead: 5,
      behind: 2,
    })
  })

  it('returns dirty=true when git status has output', async () => {
    existsSyncMock.mockReturnValue(true)
    execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: Function) => {
      if (args[0] === 'worktree') {
        cb(null, 'worktree /project\n\nworktree /project/.yaco/worktrees/dirty-task\n\n', '')
      } else if (args[0] === 'status') cb(null, ' M src/index.ts\n', '')
      else if (args[0] === 'rev-list') cb(null, '0\t0\n', '')
      else cb(new Error('no main'))
    })

    const result = await statusOf('/project', 'dirty-task')

    expect(result.active).toBe(true)
    expect(result.dirty).toBe(true)
  })

  it('handles git status failure gracefully (dirty defaults to false)', async () => {
    existsSyncMock.mockReturnValue(true)
    execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: Function) => {
      if (args[0] === 'worktree') {
        cb(null, 'worktree /project\n\nworktree /project/.yaco/worktrees/fail-status\n\n', '')
      } else if (args[0] === 'status') cb(new Error('git failed'))
      else if (args[0] === 'rev-list') cb(null, '0\t1\n', '')
      else cb(new Error('no main'))
    })

    const result = await statusOf('/project', 'fail-status')

    expect(result).toEqual({
      active: true,
      dirty: false,
      branch: 'task/fail-status',
      ahead: 1,
      behind: 0,
    })
  })

  it('handles git rev-list failure gracefully (ahead/behind default to 0)', async () => {
    existsSyncMock.mockReturnValue(true)
    execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: Function) => {
      if (args[0] === 'worktree') {
        cb(null, 'worktree /project\n\nworktree /project/.yaco/worktrees/no-main\n\n', '')
      } else if (args[0] === 'status') cb(null, '', '')
      else if (args[0] === 'rev-list') cb(new Error('no main branch'))
      else cb(new Error('no main'))
    })

    const result = await statusOf('/project', 'no-main')

    expect(result).toEqual({
      active: true,
      dirty: false,
      branch: 'task/no-main',
      ahead: 0,
      behind: 0,
    })
  })

  it('parses ahead/behind when values are non-zero', async () => {
    existsSyncMock.mockReturnValue(true)
    execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: Function) => {
      if (args[0] === 'worktree') {
        cb(null, 'worktree /project\n\nworktree /project/.yaco/worktrees/parse-test\n\n', '')
      } else if (args[0] === 'status') cb(null, '', '')
      else if (args[0] === 'rev-list') cb(null, '10\t3\n', '')
      else cb(new Error('no main'))
    })

    const result = await statusOf('/project', 'parse-test')

    expect(result.behind).toBe(10)
    expect(result.ahead).toBe(3)
  })

  it('passes correct cwd to git commands', async () => {
    existsSyncMock.mockReturnValue(true)
    execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: Function) => {
      if (args[0] === 'worktree') {
        cb(null, 'worktree /my/project\n\nworktree /my/project/.yaco/worktrees/slug\n\n', '')
      } else {
        cb(null, '', '')
      }
    })

    await statusOf('/my/project', 'slug')

    // First call (worktree list) uses project root as cwd
    expect(execFileMock.mock.calls[0][2].cwd).toBe('/my/project')
    // Subsequent calls (status, rev-list) use the worktree path as cwd
    for (const call of execFileMock.mock.calls.slice(1)) {
      if (call[1][0] === 'for-each-ref') continue // It reads the branches of the project.
      expect(call[2].cwd).toBe('/my/project/.yaco/worktrees/slug')
    }
  })

  it('handles realpathSync failure gracefully', async () => {
    existsSyncMock.mockReturnValue(true)
    realpathSyncMock.mockImplementation(() => { throw new Error('ENOENT') })
    execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: unknown, cb: Function) => {
      cb(null, 'worktree /project\n\n', '')
    })

    const result = await statusOf('/broken', 'broken')

    expect(result).toEqual({
      active: false,
      dirty: false,
      branch: 'task/broken',
      ahead: 0,
      behind: 0,
    })
  })
})

// --- listRegisteredWorktrees ---

describe('listRegisteredWorktrees', () => {
  it('parses primary + linked worktrees, marking the first as primary', async () => {
    execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: unknown, cb: Function) => {
      cb(null, [
        'worktree /repo',
        'HEAD aaaaaaa0000000000000000000000000000000',
        'branch refs/heads/main',
        '',
        'worktree /repo/.yaco/worktrees/feat',
        'HEAD bbbbbbb1111111111111111111111111111111',
        'branch refs/heads/task/feat',
        '',
      ].join('\n'), '')
    })

    const entries = await listRegisteredWorktrees('/repo')

    expect(entries).toEqual([
      { path: '/repo', head: 'aaaaaaa', branch: 'main', isPrimary: true },
      { path: '/repo/.yaco/worktrees/feat', head: 'bbbbbbb', branch: 'task/feat', isPrimary: false },
    ])
    expect(execFileMock.mock.calls[0][1]).toEqual(['worktree', 'list', '--porcelain'])
    expect(execFileMock.mock.calls[0][2].cwd).toBe('/repo')
  })

  it('labels detached HEAD and bare entries', async () => {
    execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: unknown, cb: Function) => {
      cb(null, [
        'worktree /repo',
        'HEAD ccccccc2222222222222222222222222222222',
        'detached',
        '',
        'worktree /repo/bare',
        'bare',
        '',
      ].join('\n'), '')
    })

    const entries = await listRegisteredWorktrees('/repo')

    expect(entries[0].branch).toBe('(detached)')
    expect(entries[1].branch).toBe('(bare)')
    expect(entries[1].head).toBe('')
  })

  it('returns [] when git fails (not a repo)', async () => {
    execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: unknown, cb: Function) => {
      cb(new Error('not a git repository'))
    })

    expect(await listRegisteredWorktrees('/nope')).toEqual([])
  })
})

// --- getWorktreeStatuses ---

describe('getWorktreeStatuses', () => {
  it('returns empty map when no tasks have worktree field', async () => {
    const tasks: Record<string, { title?: string; worktree?: string }> = {
      'T1': { title: 'task 1' },
      'T2': { title: 'task 2' },
    }

    const result = await getWorktreeStatuses('/project', tasks)

    expect(result.size).toBe(0)
    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('resolves statuses for tasks with worktree field', async () => {
    existsSyncMock.mockReturnValue(false) // all inactive

    const tasks: Record<string, { title?: string; worktree?: string }> = {
      'T1': { worktree: 'feat-a' },
      'T2': { title: 'no worktree' },
      'T3': { worktree: 'feat-b' },
    }

    const result = await getWorktreeStatuses('/project', tasks)

    expect(result.size).toBe(2)
    expect(result.get('feat-a')!.branch).toBe('task/feat-a')
    expect(result.get('feat-b')!.branch).toBe('task/feat-b')
  })

  it('deduplicates slugs when multiple tasks share the same worktree', async () => {
    existsSyncMock.mockReturnValue(false)

    const tasks = {
      'T1': { worktree: 'shared' },
      'T2': { worktree: 'shared' },
      'T3': { worktree: 'shared' },
    }

    const result = await getWorktreeStatuses('/project', tasks)

    // Only one unique slug, so only one entry
    expect(result.size).toBe(1)
    expect(result.has('shared')).toBe(true)
  })
})

describe('the base of the counts', () => {
  const countsWith = async (branches: string) => {
    existsSyncMock.mockReturnValue(true)
    execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: Function) => {
      if (args[0] !== 'for-each-ref') cb(null, '', '')
      else if (!args[1].includes('ahead-behind')) cb(null, branches, '')
      else if (args[1].includes('ahead-behind:refs/heads/master')) cb(null, 'refs/heads/a 3 1\nrefs/heads/b 0 2\n', '')
      else cb(new Error('no such branch'))
    })
    const statuses = await worktreeStatuses('/base', [{ path: '/base/a', branch: 'a' }, { path: '/base/b', branch: 'b' }])
    return statuses.map(({ ahead, behind }) => [ahead, behind])
  }
  const revLists = () => execFileMock.mock.calls.filter(([, args]) => args[0] === 'rev-list')

  it('is master in a repo without main', async () => {
    expect(await countsWith('refs/heads/main/foo\nrefs/heads/master\n')).toEqual([[3, 1], [0, 2]])
    expect(revLists()).toHaveLength(0)
  })

  it('is origin/main before an old master', async () => {
    await countsWith('refs/heads/master\nrefs/remotes/origin/main\n')
    expect(execFileMock.mock.calls.flatMap(([, args]) => args).filter((arg: string) => arg.includes('ahead-behind')))
      .toEqual(['--format=%(refname) %(ahead-behind:refs/remotes/origin/main)'])
  })

  it('stays when git does not answer', async () => {
    await countsWith('refs/heads/master\n')
    const answer = execFileMock.getMockImplementation()!
    execFileMock.mockImplementation((cmd: string, args: string[], opts: unknown, cb: Function) =>
      args[0] === 'for-each-ref' && !args[1].includes('ahead-behind') ? cb(new Error('timeout')) : answer(cmd, args, opts, cb))
    expect((await worktreeStatuses('/base', [{ path: '/base/a', branch: 'a' }]))[0]).toMatchObject({ ahead: 3, behind: 1 })
  })

  it('starts no git process for each worktree in a repo with neither', async () => {
    expect(await countsWith('')).toEqual([[0, 0], [0, 0]])
    expect(revLists()).toHaveLength(0)
  })
})

// --- git spawn concurrency ---

describe('git concurrency', () => {
  it('never runs more than 4 git processes at once across many worktrees', async () => {
    const slugs = Array.from({ length: 12 }, (_, i) => `wt${i}`)
    existsSyncMock.mockReturnValue(true)
    let running = 0
    let peak = 0
    execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: Function) => {
      running++
      peak = Math.max(peak, running)
      setTimeout(() => {
        running--
        if (args[0] === 'worktree') {
          cb(null, ['worktree /p', '', ...slugs.flatMap(s => [`worktree /p/.yaco/worktrees/${s}`, ''])].join('\n'), '')
        } else cb(null, '', '')
      }, 5)
    })

    const tasks = Object.fromEntries(slugs.map(s => [s, { worktree: s }]))
    const results = await getWorktreeStatuses('/p', tasks)

    expect(results.size).toBe(12)
    expect([...results.values()].every(r => r.active)).toBe(true)
    expect(peak).toBe(4)
  })
})

// --- dirty flag reuse ---

describe('worktreeStatuses', () => {
  const SPAWN_MS = 100
  let dirty: boolean
  let statusReads: string[]

  beforeEach(() => {
    vi.useFakeTimers()
    dirty = false
    statusReads = []
    execFileMock.mockImplementation((_cmd: string, args: string[], opts: { cwd: string }, cb: Function) => {
      if (args[0] === 'status') statusReads.push(opts.cwd)
      const out = args[0] === 'for-each-ref' ? Array.from({ length: 400 }, (_, i) => `refs/heads/b${i} 0 0\n`).join('')
        : args[0] === 'status' && dirty ? ' M f\n' : ''
      setTimeout(() => cb(null, out, ''), SPAWN_MS)
    })
  })
  afterEach(() => { vi.useRealTimers() })

  async function settle<T>(promise: Promise<T>): Promise<T> {
    await vi.advanceTimersByTimeAsync(30_000)
    return promise
  }
  const many = (root: string, count: number) =>
    Array.from({ length: count }, (_, i) => ({ path: `${root}/wt${i}`, branch: `b${i}` }))

  it('shares one git status per worktree between concurrent callers', async () => {
    const worktrees = many('/share', 3)
    await settle(Promise.all([worktreeStatuses('/share', worktrees), worktreeStatuses('/share', worktrees)]))
    expect(statusReads).toHaveLength(3)
  })

  it('reuses the flags of a slow batch for a minute after its end', async () => {
    const worktrees = many('/slow', 400) // 400 x 100 ms, 4 at a time: 10 s
    await settle(worktreeStatuses('/slow', worktrees))
    expect(statusReads).toHaveLength(400)

    dirty = true
    const held = await settle(worktreeStatuses('/slow', worktrees))
    expect(statusReads).toHaveLength(400)
    expect(held.some(s => s.dirty)).toBe(false)

    await vi.advanceTimersByTimeAsync(9_000) // 69 s from the start, 59 s from the end
    void worktreeStatuses('/slow', worktrees)
    expect(statusReads).toHaveLength(400)

    await vi.advanceTimersByTimeAsync(2_000)
    await settle(worktreeStatuses('/slow', worktrees))
    const fresh = await settle(worktreeStatuses('/slow', worktrees))
    expect(statusReads).toHaveLength(800)
    expect(fresh.every(s => s.dirty)).toBe(true)
  })

  it.each([
    ['a poll each 60 s, batch of 50 s', 400, 500, 60_000],
    ['a poll each 60 s, batch of 150 s', 400, 1_500, 60_000],
    ['a request at each limit, batch of 50 s', 400, 500, 30_000],
    ['a request at each limit, batch of 150 s', 400, 1_500, 30_000],
    ['a poll each 60 s, each git status times out', 40, 5_000, 60_000],
    ['a request at each limit, each git status times out', 40, 5_000, 30_000],
  ])('answers the first request, and the later ones from one batch: %s', async (name, count, spawnMs, everyMs) => {
    const root = `/${name}`
    const worktrees = many(root, count)
    execFileMock.mockImplementation((_cmd: string, args: string[], opts: { cwd: string }, cb: Function) => {
      if (args[0] === 'status') statusReads.push(opts.cwd)
      const out = args[0] === 'worktree' ? worktrees.map(w => `worktree ${w.path}\nbranch refs/heads/${w.branch}\n\n`)
        : args[0] === 'for-each-ref' ? worktrees.map(w => `refs/heads/${w.branch} 0 0\n`) : []
      const error = args[0] === 'status' && spawnMs >= 5_000 ? new Error('timeout') : null
      setTimeout(() => cb(error, out.join(''), ''), args[0] === 'status' ? spawnMs : 20)
    })
    let answeredInTime = 0
    let requests = 0
    while (!answeredInTime && ++requests < 20) {
      const start = Date.now()
      void listRegisteredWorktrees(root).then(entries => worktreeStatuses(root, entries)).then(statuses => {
        if (Date.now() - start < 30_000) answeredInTime = statuses.length
      })
      await vi.advanceTimersByTimeAsync(everyMs)
    }
    expect(answeredInTime).toBe(count)
    expect(requests).toBe(1)
    await vi.advanceTimersByTimeAsync(count * spawnMs / 4)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(statusReads).toHaveLength(count)
  })

  it('does not count the wait for a slot', async () => {
    const worktrees = many('/wait', 40) // 1 s, reused for 9 s
    await settle(worktreeStatuses('/wait', worktrees))
    await settle(worktreeStatuses('/wait', worktrees))
    expect(statusReads).toHaveLength(80)
  })

  it('a slow batch of one repo holds neither the worktree lists nor the statuses of another', async () => {
    const batch = worktreeStatuses('/busy', many('/busy', 400)) // 10 s
    await vi.advanceTimersByTimeAsync(50)
    const done: string[] = []
    void listRegisteredWorktrees('/busy').then(() => done.push('own list'))
    void listRegisteredWorktrees('/quiet').then(() => done.push('list'))
    void worktreeStatuses('/quiet', many('/quiet', 3)).then(() => done.push('statuses'))
    await vi.advanceTimersByTimeAsync(3 * SPAWN_MS)
    expect(done).toEqual(['own list', 'list'])
    await vi.advanceTimersByTimeAsync(5 * SPAWN_MS)
    expect(done).toContain('statuses')
    await settle(batch)
    expect(statusReads).toHaveLength(403)
  })

  it('many requests at once share one worktree list', async () => {
    const lists = Promise.all(Array.from({ length: 24 }, () => listRegisteredWorktrees('/many')))
    await vi.advanceTimersByTimeAsync(SPAWN_MS)
    await lists
    expect(execFileMock.mock.calls.filter(call => call[2].cwd === '/many')).toHaveLength(1)
    await settle(listRegisteredWorktrees('/many'))
    expect(execFileMock.mock.calls.filter(call => call[2].cwd === '/many')).toHaveLength(2)
  })

  it('keeps the last flag when git fails', async () => {
    dirty = true
    const worktrees = many('/kept', 1)
    await settle(worktreeStatuses('/kept', worktrees))
    execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: unknown, cb: Function) => { cb(new Error('timeout')) })
    expect((await worktreeStatuses('/kept', worktrees))[0].dirty).toBe(true)
  })

  it('reads a worktree again some seconds after one failure', async () => {
    const worktrees = many('/once', 1)
    execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: unknown, cb: Function) => {
      setTimeout(() => cb(new Error('timeout')), 5_000)
    })
    const failed = worktreeStatuses('/once', worktrees)
    await vi.advanceTimersByTimeAsync(15_000)
    expect((await failed)[0].dirty).toBe(false)

    await vi.advanceTimersByTimeAsync(12_000)
    execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: Function) => {
      cb(null, args[0] === 'status' ? ' M f\n' : '', '')
    })
    expect((await worktreeStatuses('/once', worktrees))[0].dirty).toBe(true)
  })

  it('answers after 1 s with the last flags, and tells each call that gave others', async () => {
    dirty = true
    const worktrees = many('/late', 100) // 2.5 s
    const late = vi.fn()
    let answer: boolean[] | undefined
    void worktreeStatuses('/late', worktrees, late).then(s => { answer = s.map(({ dirty }) => dirty) })
    await vi.advanceTimersByTimeAsync(1_200)
    expect(answer).toHaveLength(100)
    expect(answer!.at(-1)).toBe(false)
    const latePage2 = vi.fn()
    void worktreeStatuses('/late', worktrees.slice(50), latePage2)
    expect(late).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(5_000)
    expect(late).toHaveBeenCalledTimes(1)
    expect(latePage2).toHaveBeenCalledTimes(1)
    expect((await settle(worktreeStatuses('/late', worktrees, late))).every(s => s.dirty)).toBe(true)
    expect(statusReads).toHaveLength(100)

    await vi.advanceTimersByTimeAsync(60_000)
    await settle(worktreeStatuses('/late', worktrees, late)) // The same flags again.
    expect(statusReads).toHaveLength(200)
    expect(late).toHaveBeenCalledTimes(1)
  })

  it('reads only the checkout that changed again while the flags of a quick batch are young', async () => {
    const worktrees = many('/changed', 3)
    const first = worktreeStatuses('/changed', worktrees)
    await vi.advanceTimersByTimeAsync(1_000)
    await first
    dirty = true
    forgetDirty('/changed/wt1')
    const second = worktreeStatuses('/changed', worktrees)
    await vi.advanceTimersByTimeAsync(1_000)
    expect((await second).map(s => s.dirty)).toEqual([false, true, false])
    expect(statusReads.slice(3)).toEqual(['/changed/wt1'])
  })

  it('a change during a read is in the next answer', async () => {
    const worktrees = many('/during', 1)
    const first = worktreeStatuses('/during', worktrees)
    await vi.advanceTimersByTimeAsync(SPAWN_MS * 1.5) // After the look for the base.
    forgetDirty('/during/wt0')
    const second = worktreeStatuses('/during', worktrees)
    await vi.advanceTimersByTimeAsync(1_000)
    await Promise.all([first, second])
    expect(statusReads).toHaveLength(2)
  })

  it('reads a worktree again soon when its batch was quick, and a new one at once', async () => {
    const worktrees = many('/quick', 2)
    await settle(worktreeStatuses('/quick', worktrees)) // 30 s pass
    await settle(worktreeStatuses('/quick', [...worktrees, { path: '/quick/new', branch: 'new' }]))
    expect(statusReads).toEqual(['/quick/wt0', '/quick/wt1', '/quick/wt0', '/quick/wt1', '/quick/new'])
  })
})
