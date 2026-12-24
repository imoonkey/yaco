import { expect, it, vi } from 'vitest'

const execFileMock = vi.hoisted(() => vi.fn())
vi.mock('child_process', async (orig) => ({ ...await orig<typeof import('child_process')>(), execFile: execFileMock }))

const { readGit } = await import('../read-git')

it('runs at most 12 git processes at a time, and each call gets its answer', async () => {
  let running = 0
  let peak = 0
  execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, done: Function) => {
    peak = Math.max(peak, ++running)
    setTimeout(() => {
      running--
      // A command that fails gives its slot back too.
      done(args[0] === '3' ? new Error('failed') : null, `out ${args[0]}`)
    }, 2)
  })
  const reads = await Promise.all(Array.from({ length: 50 }, (_, i) => readGit('/', [String(i)])))
  expect(peak).toBe(12)
  expect(reads.map(r => r.stdout)).toEqual(Array.from({ length: 50 }, (_, i) => `out ${i}`))
  expect(reads.filter(r => r.error)).toHaveLength(1)
})
