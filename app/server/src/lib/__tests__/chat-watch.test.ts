/** The watch on the log of a visible Chat: real files and real `fs.watch`. The number of
 *  watches is read from the calls, because `close` is what gives an inotify watch back. */

import { appendFileSync, closeSync, mkdtempSync, openSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fsWatch = vi.hoisted(() => ({ open: 0, fail: false }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    watch: (...args: Parameters<typeof fs.watch>) => {
      if (fsWatch.fail) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' })
      const watcher = fs.watch(...args)
      const close = watcher.close.bind(watcher)
      fsWatch.open++
      watcher.close = () => { fsWatch.open--; close() }
      return watcher
    },
  }
})
/** An inode number that every file has, as when a new file gets that of a deleted one. */
const sameInode = vi.hoisted(() => ({ on: false }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, stat: async (path: string) => { const file = await fs.stat(path); return sameInode.on ? { ...file, ino: 7, dev: path.includes('mount') ? 2 : 1 } : file } }
})

import { addSSEClient, removeSSEClient } from '../notify'
import { JOIN_MS, LEASE_MS, stopChatWatches, watchChatLog } from '../chat-watch'

let dir: string
let log: string
let signals: string[]
let heldOpen: number | null = null
const client = (event: string, data: string) => { if (event === 'chat') signals.push(data) }
/** Long enough for an inotify event and the window that joins them. */
const settle = () => sleep(JOIN_MS * 4)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'yaco-chat-watch-'))
  log = join(dir, 'log.jsonl')
  writeFileSync(log, 'one\n')
  signals = []
  fsWatch.fail = false
  sameInode.on = false
  addSSEClient(client)
})
afterEach(() => {
  vi.useRealTimers()
  if (heldOpen !== null) closeSync(heldOpen)
  heldOpen = null
  stopChatWatches()
  removeSSEClient(client)
  rmSync(dir, { recursive: true, force: true })
  expect(fsWatch.open).toBe(0)
})

describe('signal', () => {
  it('names the session, once for the writes of 50 ms', async () => {
    await watchChatLog('a', log)
    for (let i = 0; i < 4; i++) {
      appendFileSync(log, 'more\n')
      await sleep(5)
    }
    await settle()
    expect(signals).toEqual(['a'])
    appendFileSync(log, 'later\n')
    await settle()
    expect(signals).toEqual(['a', 'a'])
  })

  it('comes while the agent writes without a pause', async () => {
    await watchChatLog('a', log)
    const until = Date.now() + JOIN_MS * 8
    while (Date.now() < until) {
      appendFileSync(log, 'more\n')
      await sleep(JOIN_MS / 5)
    }
    expect(signals.length).toBeGreaterThanOrEqual(2)
  })

  it('does not come from a log that nobody reads', async () => {
    const other = join(dir, 'other.jsonl')
    writeFileSync(other, '')
    await watchChatLog('a', log)
    appendFileSync(other, 'more\n')
    await settle()
    expect(signals).toEqual([])
  })
})

describe('the watched file', () => {
  it('has one watch for all its readers, also when they come at once', async () => {
    await Promise.all([watchChatLog('a', log), watchChatLog('a', log), watchChatLog('a', log)])
    await watchChatLog('a', log)
    expect(fsWatch.open).toBe(1)
    expect(signals).toEqual([])
  })

  it('moves to a new log, and tells the other readers', async () => {
    const next = join(dir, 'next.jsonl')
    writeFileSync(next, '')
    await watchChatLog('a', log)
    await watchChatLog('a', next)
    expect(signals).toEqual(['a'])
    expect(fsWatch.open).toBe(1)
    appendFileSync(log, 'old\n')
    await settle()
    expect(signals).toEqual(['a'])
    appendFileSync(next, 'new\n')
    await settle()
    expect(signals).toEqual(['a', 'a'])
  })

  it('moves to a log on another device that has the same inode number', async () => {
    sameInode.on = true
    const next = join(dir, 'mount.jsonl')
    writeFileSync(next, '')
    await watchChatLog('a', log)
    await watchChatLog('a', next)
    signals = []
    appendFileSync(next, 'new\n')
    await settle()
    expect(signals).toEqual(['a'])
  })

  it.each([
    ['renamed over', () => { writeFileSync(join(dir, 'tmp'), 'two\n'); renameSync(join(dir, 'tmp'), log) }],
    ['deleted and made again', () => { unlinkSync(log); writeFileSync(log, 'two\n') }],
    ['replaced while the agent has it open', () => {
      heldOpen = openSync(log, 'a')
      writeFileSync(join(dir, 'tmp'), 'two\n')
      renameSync(join(dir, 'tmp'), log)
    }],
    ['replaced by a file with the same inode number', () => { unlinkSync(log); writeFileSync(log, 'two\n') }],
  ])('is found again when it was %s', async (how, replace) => {
    sameInode.on = how.includes('same inode')
    await watchChatLog('a', log)
    replace()
    await settle()
    expect(signals).toEqual(['a'])
    await watchChatLog('a', log) // The read that the signal asks for.
    signals = []
    appendFileSync(log, 'more\n')
    await settle()
    expect(signals).toEqual(['a'])
    expect(fsWatch.open).toBe(1)
  })

  it('can be missing: the read that finds it sets the watch', async () => {
    const late = join(dir, 'late.jsonl')
    await watchChatLog('a', null)
    await watchChatLog('a', late)
    expect(fsWatch.open).toBe(0)
    writeFileSync(late, '')
    await watchChatLog('a', late)
    appendFileSync(late, 'first\n')
    await settle()
    expect(signals).toEqual(['a'])
  })
})

describe('lease', () => {
  it('ends when no read renews it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await watchChatLog('a', log)
    vi.advanceTimersByTime(LEASE_MS - 1)
    await watchChatLog('a', log)
    vi.advanceTimersByTime(LEASE_MS - 1)
    expect(fsWatch.open).toBe(1)
    vi.advanceTimersByTime(1)
    expect(fsWatch.open).toBe(0)
    vi.useRealTimers()
    appendFileSync(log, 'more\n')
    await settle()
    expect(signals).toEqual([])
  })

  it('a watch that cannot be set is no error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fsWatch.fail = true
    await expect(watchChatLog('a', log)).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})
