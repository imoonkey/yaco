import { fstatSync, readdirSync } from 'node:fs'
import { expect, it } from 'vitest'
import { releasePty } from '../pty-io'
import { spawnPty } from '../pty-spawn'
import { makeSpawnHelperExecutable } from '../spawn-helper'

const isOpen = (fd: number) => { try { return Boolean(fstatSync(fd)) } catch { return false } }
const openFds = () => readdirSync('/dev/fd').map(Number).filter(isOpen).length

// macOS keeps one kqueue for each program that ends (node-pty 1.1.0). It is no PTY.
const KQUEUES = process.platform === 'darwin' ? 1 : 0

/** Run `count` programs in a terminal, each until its descriptor is closed. */
async function openAndClose(count: number, close: (pty: ReturnType<typeof spawnPty>) => void): Promise<void> {
  for (let i = 0; i < count; i++) {
    const pty = spawnPty('/bin/sh', ['-c', 'read line'], { cols: 80, rows: 24 })
    const { fd } = pty as unknown as { fd: number }
    const ended = new Promise(resolve => pty.onExit(resolve))
    close(pty)
    await ended
    await expect.poll(() => isOpen(fd)).toBe(false)
  }
}

// Only macOS can make this red. Run it there after a change of node-pty.
it('a closed terminal leaves no PTY open', async () => {
  makeSpawnHelperExecutable()
  await openAndClose(1, releasePty)
  const before = openFds()
  await openAndClose(10, releasePty)
  expect(openFds() - before).toBeLessThanOrEqual(10 * KQUEUES)
})

it.runIf(process.platform === 'darwin')('a terminal that cannot start leaves no PTY open', () => {
  makeSpawnHelperExecutable()
  const tooLong = 'x'.repeat(2_000_000)
  const before = openFds()
  for (let i = 0; i < 5; i++) expect(() => spawnPty('/bin/echo', [tooLong], {})).toThrow()
  expect(openFds()).toBe(before)
})

it('the terminals that are open stay open', async () => {
  makeSpawnHelperExecutable()
  const first = spawnPty('/bin/cat', [], { cols: 80, rows: 24 })
  const second = spawnPty('/bin/cat', [], { cols: 80, rows: 24 })
  try {
    for (const pty of [first, second]) {
      const echo = new Promise<void>(resolve => { pty.onData(data => { if (data.includes('still here')) resolve() }) })
      ;(pty as unknown as { write(data: string): void }).write('still here\r')
      await echo
    }
  } finally {
    releasePty(first)
    releasePty(second)
  }
})
