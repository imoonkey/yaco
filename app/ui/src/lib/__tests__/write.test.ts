import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { answerPrompt, closeSession, interruptSession, renameSession, sendToSession } from '../../hooks/useApi'
import { ApiError } from '../apiError'
import { NoAnswerError, toastFailure, write, WRITE_LIMIT_MS } from '../write'

/** A request that hangs until its signal ends it, as in a browser. */
const hang = (_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
  init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
})

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('gives up a write that gets no answer, and sends it once', async () => {
  const fetch = vi.fn(hang)
  vi.stubGlobal('fetch', fetch)
  const end = vi.fn()
  void write('POST', '/api/x', { a: 1 }).catch(end)
  await vi.advanceTimersByTimeAsync(WRITE_LIMIT_MS - 1)
  expect(end).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(end.mock.calls[0]![0]).toBeInstanceOf(NoAnswerError)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it.each([
  ['send', () => sendToSession('a', 'hello', [])],
  ['answer', () => answerPrompt('a', 'id', { decision: 'allow' })],
  ['Stop', () => interruptSession('a')],
  ['Close', () => closeSession('a', 'claude')],
  ['rename', () => renameSession('a', 'b')],
])('a %s waits for the 60 s of the server', async (_what, call) => {
  vi.stubGlobal('fetch', vi.fn(hang))
  const end = vi.fn()
  void call().catch(end)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(end).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(end.mock.calls[0]![0]).toBeInstanceOf(NoAnswerError)
})

it('has the same error for a connection that is lost', async () => {
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
  await expect(write('POST', '/api/x')).rejects.toBeInstanceOf(NoAnswerError)
})

it('has the same error for a proxy that lost the server, and not for the server itself', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(new Response('', { status: 502 })))
  await expect(write('POST', '/api/x')).rejects.toBeInstanceOf(NoAnswerError)
  vi.stubGlobal('fetch', () => Promise.resolve(new Response('{"error":"no rg"}', { status: 503 })))
  await expect(write('POST', '/api/x')).rejects.toEqual(new ApiError(503, { error: 'no rg' }))
})

it('keeps the reason of a refusal', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(new Response('{"error":"taken"}', { status: 409 })))
  await expect(write('POST', '/api/x')).rejects.toEqual(new ApiError(409, { error: 'taken' }))
})

it('does not call a write without an answer failed', () => {
  const error = vi.spyOn(toast, 'error').mockReturnValue('id')
  toastFailure('save a.md', new NoAnswerError(), 'save:a.md')
  toastFailure('save a.md', new ApiError(409, { error: 'taken' }), 'save:a.md')
  expect(error.mock.calls).toEqual([
    ['Save a.md: No answer from the server. It is not certain that this was done.', { id: 'save:a.md', duration: Infinity, closeButton: true }],
    ['Failed to save a.md: taken', { id: 'save:a.md' }],
  ])
})
