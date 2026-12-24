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

/** The input that lands in a file which gets the fd number of the closed terminal. */
async function strayInput(proc: pty.IPty): Promise<string> {
  const { fd } = proc as pty.IPty & { fd: number }
  const file = join(dir, 'next')
  const fds: number[] = []
  try {
    do {
      for (const open of fds.splice(0)) closeSync(open)
      await new Promise(resolve => setImmediate(resolve))
      do fds.push(openSync(file, 'a')); while (fds.at(-1)! < fd)
    } while (fds.at(-1) !== fd)
    await new Promise(resolve => setTimeout(resolve, 100))
    return readFileSync(file, 'utf-8')
  } finally {
    for (const open of fds) closeSync(open)
  }
}

// The system gives the number of a closed fd to the next file or socket.
it('the last input of a terminal never reaches a file that opens after it', async () => {
  const proc = pty.spawn('/bin/cat', [], {})
  // Busy workers: the write of the terminal waits behind them.
  for (let i = 0; i < 8; i++) pbkdf2('a', 'b', 50_000, 64, 'sha512', () => {})
  proc.write('last input')
  releaseSession(proc)
  expect(await strayInput(proc)).toBe('')
})

/** A terminal with more input than the PTY holds, and nothing that reads it. */
async function fullPty(command: string): Promise<{ proc: pty.IPty; queue: unknown[] }> {
  const proc = pty.spawn('/bin/sh', ['-c', `stty raw -echo; echo ready; ${command}`], {})
  await new Promise<void>(resolve => { proc.onData(data => { if (data.includes('ready')) resolve() }) })
  proc.write('x'.repeat(200_000))
  return { proc, queue: (proc as unknown as { _writeStream: { _writeQueue: unknown[] } })._writeStream._writeQueue }
}

it('drops the rest of the input when nothing reads it', async () => {
  const { proc, queue } = await fullPty('exec sleep 30')
  const destroy = vi.spyOn(proc as pty.IPty & { destroy(): void }, 'destroy')
  releaseSession(proc)
  expect(destroy).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(destroy).toHaveBeenCalled(), { timeout: 5000 })
  expect(queue).toHaveLength(0)
})

it('drops the rest of the input at once when the session has ended', async () => {
  const { proc, queue } = await fullPty('sleep 0.2')
  await new Promise<void>(resolve => { proc.onExit(() => resolve()) })
  releaseSession(proc)
  expect(queue).toHaveLength(0)
})
