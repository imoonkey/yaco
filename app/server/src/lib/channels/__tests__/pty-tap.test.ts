import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

// No tmux: the pipe is the subject.
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  return {
    ...real,
    spawnSync: (cmd: string, args: string[]) => cmd === 'tmux' ? { status: 0 } : real.spawnSync(cmd, args),
  }
})
const { acquireTap, releaseTap } = await import('../pty-tap')

const dir = mkdtempSync(join(tmpdir(), 'yaco-tap-test-'))
vi.stubEnv('TMPDIR', dir)
afterEach(async () => {
  await releaseTap('worker')
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it('makes a pipe that only the user can read', async () => {
  await acquireTap('worker')
  expect(statSync(join(dir, 'wf-wechat-tap-worker.fifo')).mode & 0o777).toBe(0o600)
})
