import { pbkdf2 } from 'node:crypto'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as pty from 'node-pty'
import { releaseSession } from '../terminal'
import { makeSpawnHelperExecutable } from '../spawn-helper'

let dir: string
beforeEach(() => { makeSpawnHelperExecutable(); dir = mkdtempSync(join(tmpdir(), 'yaco-terminal-release-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

// The system gives the number of a closed fd to the next file or socket.
it('the last input of a terminal never reaches a file that opens after it', async () => {
  const proc = pty.spawn('/bin/cat', [], {}) as pty.IPty & { fd: number }
  const exited = vi.fn()
  proc.onExit(exited)
  // Busy workers: the write of the terminal waits behind them.
  for (let i = 0; i < 8; i++) pbkdf2('a', 'b', 50_000, 64, 'sha512', () => {})
  proc.write('last input')
  releaseSession(proc)

  const file = join(dir, 'next')
  const fds: number[] = []
  try {
    do fds.push(openSync(file, 'a')); while (fds.at(-1)! < proc.fd)
    await vi.waitFor(() => expect(exited).toHaveBeenCalled(), { timeout: 5000 })
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(readFileSync(file, 'utf-8')).toBe('')
  } finally {
    for (const fd of fds) closeSync(fd)
  }
})
