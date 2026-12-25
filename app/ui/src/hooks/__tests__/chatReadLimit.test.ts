// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fetchChatPage, fetchPrompt, fetchSubagentSteps } from '../useApi'

/** A dead connection: no answer and no error, until the request is aborted. */
const hang = vi.fn((_url: string, init?: RequestInit) => new Promise((_, reject) => {
  init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
}))

beforeEach(() => {
  vi.useFakeTimers()
  hang.mockClear()
  vi.stubGlobal('fetch', hang)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it.each([
  ['the log', (signal: AbortSignal) => fetchChatPage('a-1', null, signal)],
  ['the open prompt', (signal: AbortSignal) => fetchPrompt('a-1', signal)],
  ['the steps of subagents', (signal: AbortSignal) => fetchSubagentSteps('a-1', ['x'], signal)],
])('a read of %s on a dead connection ends, so that its loop can ask again', async (_name, read) => {
  let ended = false
  read(new AbortController().signal).catch(() => { ended = true })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(ended).toBe(false)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(ended).toBe(true)
})

it('the caller still ends a read, also when it did so before the read', async () => {
  const caller = new AbortController()
  const read = fetchPrompt('a-1', caller.signal)
  caller.abort()
  await expect(read).rejects.toThrow('aborted')
  hang.mockImplementationOnce(async (_url, init) => { init!.signal!.throwIfAborted() })
  await expect(fetchPrompt('a-1', caller.signal)).rejects.toThrow()
  expect(vi.getTimerCount()).toBe(0)
})
