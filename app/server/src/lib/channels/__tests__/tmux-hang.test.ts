import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sendEscape } from '../keys'
import { acquireTap, hasTap } from '../pty-tap'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'yaco-tap-hang-'))
  // `trap` ignores the default signal of a limit.
  writeFileSync(join(dir, 'tmux'), `#!/bin/sh\ntrap '' TERM\nexec sleep 6\n`)
  chmodSync(join(dir, 'tmux'), 0o755)
  vi.stubEnv('PATH', `${dir}:${process.env.PATH}`)
  vi.stubEnv('TMPDIR', dir)
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it('a tmux that hangs stops neither an Escape nor a tap', async () => {
  const start = Date.now()
  sendEscape('worker')
  await expect(acquireTap('worker')).rejects.toThrow(/pipe-pane failed/)
  expect(hasTap('worker')).toBe(false)
  expect(Date.now() - start).toBeLessThan(10_000)
}, 20_000)
