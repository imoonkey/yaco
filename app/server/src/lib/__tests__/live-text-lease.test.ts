/** The lease on the live text of an agent: the file is there only while a Chat reads. */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LEASE_MS } from '../chat-watch'
import { leaseLiveText, startLiveText, stopLiveText } from '../live-text-lease'

const original = process.env.YACO_HOME
let home: string
const session = (provider = 'claude', sessionId = 'abc') =>
  ({ handle: 'h', provider, sessionPath: '/', pid: 1, sessionId, status: 'processing', createdAt: '' }) as Parameters<typeof leaseLiveText>[0]
const file = (id = 'abc') => join(home, 'live-text', `${id}.jsonl`)

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'yaco-live-text-'))
  process.env.YACO_HOME = home
  void startLiveText() // It has nothing to delete here.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(async () => {
  await stopLiveText()
  vi.useRealTimers()
  vi.restoreAllMocks()
  if (original === undefined) delete process.env.YACO_HOME
  else process.env.YACO_HOME = original
  rmSync(home, { recursive: true, force: true })
})

it('keeps the file while reads come, and deletes it after the last one', async () => {
  expect(await leaseLiveText(session())).toBe(file())
  vi.advanceTimersByTime(LEASE_MS - 1)
  expect(await leaseLiveText(session())).toBe(file())
  vi.advanceTimersByTime(LEASE_MS - 1)
  await sleep(30) // A delete would be done.
  expect(existsSync(file())).toBe(true)
  vi.advanceTimersByTime(1)
  await vi.waitFor(() => expect(existsSync(file())).toBe(false))
  // The next Chat starts it again.
  await leaseLiveText(session())
  expect(existsSync(file())).toBe(true)
})

it('makes none for an agent without such a hook', async () => {
  expect(await leaseLiveText(session('codex'))).toBeNull()
  expect(existsSync(join(home, 'live-text'))).toBe(false)
})

it('leaves no file at the end, and takes those of a crash at the start', async () => {
  await leaseLiveText(session())
  await leaseLiveText(session('claude', 'next'))
  void stopLiveText() // Not awaited: the exit of the process does not wait.
  expect([file(), file('next')].some(existsSync)).toBe(false)
  writeFileSync(file('lost'), '')
  await startLiveText()
  expect(existsSync(file('lost'))).toBe(false)
})

it('makes none after the end, also for a read that was under way', async () => {
  const read = vi.fn()
  const underWay = leaseLiveText(session()).finally(read)
  await stopLiveText()
  for (let i = 0; i < 9; i++) await null // Its callbacks, but no work on a disk.
  expect(read).toHaveBeenCalled() // So the process can exit now.
  expect(existsSync(file())).toBe(false)
  expect(await underWay).toBeNull()
  rmSync(join(home, 'live-text'), { recursive: true })
  expect(await leaseLiveText(session('claude', 'late'))).toBeNull()
  expect(existsSync(join(home, 'live-text'))).toBe(false)
})

it('a file that cannot be made is a warning', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  mkdirSync(file(), { recursive: true })
  expect(await leaseLiveText(session())).toBeNull()
  expect(warn).toHaveBeenCalledOnce()
})
