import { beforeEach, expect, it, vi, onTestFinished } from 'vitest'

const execFileMock = vi.hoisted(() => vi.fn())
vi.mock('child_process', async (orig) => ({ ...await orig<typeof import('child_process')>(), execFile: execFileMock }))

const { readGit } = await import('../read-git')
const { worktreeStatuses } = await import('../worktree')

type Done = (error: Error | null, stdout: string) => void
beforeEach(() => { execFileMock.mockReset() })

it('runs at most 12 git processes at a time, and each call gets its answer', async () => {
  let running = 0
  let peak = 0
  execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, done: Done) => {
    peak = Math.max(peak, ++running)
    setTimeout(() => {
      running--
      // A command that fails gives its slot back too.
      done(args[0] === '3' ? new Error('failed') : null, `out ${args[0]}`)
    }, 2)
  })
  const reads = await Promise.all(Array.from({ length: 50 }, (_, i) => readGit(`/repo${i}`, [String(i)])))
  expect(peak).toBe(12)
  expect(reads.map(r => r.stdout)).toEqual(Array.from({ length: 50 }, (_, i) => `out ${i}`))
  expect(reads.filter(r => r.error)).toHaveLength(1)
})

it('a folder with slow git processes does not hold the others', async () => {
  const slow: Done[] = []
  execFileMock.mockImplementation((_cmd: string, _args: string[], { cwd }: { cwd: string }, done: Done) => {
    if (cwd === '/slow') slow.push(done)
    else done(null, 'quick')
  })
  const reads = Array.from({ length: 20 }, () => readGit('/slow', ['ls-files']))
  expect((await readGit('/other', ['status'])).stdout).toBe('quick')
  expect(slow).toHaveLength(4)
  for (let i = 0; i < 20; i++) {
    await vi.waitFor(() => expect(slow.length).toBeGreaterThan(i))
    slow[i](null, 'late')
  }
  expect((await Promise.all(reads)).every(r => r.stdout === 'late')).toBe(true)
})

it('gives a git that cannot start as an error of the read', async () => {
  execFileMock.mockImplementation(() => { throw new Error('spawn ENOMEM') })
  expect((await readGit('/repo', ['status'])).error?.message).toBe('spawn ENOMEM')
})

it('a wait for a slot does not make a dirty flag last longer', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  let dirty = ''
  const slow: Done[] = []
  execFileMock.mockImplementation((_cmd: string, args: string[], { cwd }: { cwd: string }, done: Done) => {
    if (cwd.startsWith('/slow')) slow.push(done)
    else done(null, args[0] === 'status' ? dirty : '')
  })
  const held = Array.from({ length: 12 }, (_, i) => readGit(`/slow${i}`, ['ls-files']))
  const read = () => worktreeStatuses('/p', [{ path: '/p', branch: 'main' }])
  const first = read()
  await vi.advanceTimersByTimeAsync(20_000)
  slow.forEach(done => done(null, ''))
  await Promise.all([first, ...held])
  dirty = ' M a'
  await vi.advanceTimersByTimeAsync(11_000)
  expect((await read())[0].dirty).toBe(true)
})
