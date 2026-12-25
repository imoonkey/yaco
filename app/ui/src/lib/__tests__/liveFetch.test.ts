import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { liveFetch, resendUnanswered } from '../liveFetch'

/** Never answers, and ends with its signal, as `fetch` does. */
const hang = (_url: string, { signal }: { signal: AbortSignal }) => new Promise<Response>((_, reject) => {
  signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
})
const fetchMock = vi.fn()
beforeEach(() => { vi.useFakeTimers(); fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('sends a read again that a dead connection holds', async () => {
  const answer = new Response('ok')
  fetchMock.mockImplementationOnce(hang).mockResolvedValueOnce(answer)
  const read = liveFetch('/x')
  resendUnanswered()
  await vi.advanceTimersByTimeAsync(1900)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(200)
  expect(await read).toBe(answer)
})

it('leaves a read alone that was sent after the connection opened', async () => {
  fetchMock.mockImplementation(hang)
  resendUnanswered()
  void liveFetch('/x').catch(() => {})
  await vi.advanceTimersByTimeAsync(5000)
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('ends when the caller aborts, and on an error', async () => {
  const caller = new AbortController()
  fetchMock.mockImplementationOnce(hang)
  const read = liveFetch('/x', caller.signal)
  caller.abort()
  await expect(read).rejects.toThrow('aborted')
  fetchMock.mockRejectedValueOnce(new TypeError('no network'))
  await expect(liveFetch('/x')).rejects.toThrow('no network')
  expect(fetchMock).toHaveBeenCalledTimes(2)
})
