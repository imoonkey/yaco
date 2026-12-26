import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { doubtConnection, liveFetch, resendUnanswered } from '../liveFetch'

/** Never answers, and ends with its signal, as `fetch` does. */
const hang = (_url: string, { signal }: { signal: AbortSignal }) => new Promise<Response>((_, reject) => {
  signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
})
const fetchMock = vi.fn()
beforeEach(() => { vi.useFakeTimers(); fetchMock.mockReset(); doubtConnection(); vi.stubGlobal('fetch', fetchMock) })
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

it('sends it again until there is an answer, each time after a longer wait', async () => {
  const answer = new Response('ok')
  fetchMock.mockImplementationOnce(hang).mockImplementationOnce(hang).mockResolvedValueOnce(answer)
  const read = liveFetch('/x')
  resendUnanswered()
  await vi.advanceTimersByTimeAsync(5900)
  expect(fetchMock).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(200)
  expect(await read).toBe(answer)
})

it('leaves a slow read alone when another one got its answer', async () => {
  const caller = new AbortController()
  fetchMock.mockImplementationOnce(hang).mockResolvedValueOnce(new Response('ok'))
  const slow = liveFetch('/slow', caller.signal)
  await liveFetch('/x') // Before the socket is open.
  resendUnanswered()
  await vi.advanceTimersByTimeAsync(5000)
  expect(fetchMock).toHaveBeenCalledTimes(2)
  caller.abort()
  await expect(slow).rejects.toThrow('aborted')
})

it('sends a read again also when one of before the sleep gets its answer now', async () => {
  let wake = (_: Response) => {}
  const answer = new Response('ok')
  fetchMock.mockReturnValueOnce(new Promise(resolve => { wake = resolve })).mockImplementationOnce(hang).mockResolvedValueOnce(answer)
  const early = liveFetch('/early')
  doubtConnection()
  const read = liveFetch('/x')
  resendUnanswered()
  wake(new Response('early'))
  await early
  await vi.advanceTimersByTimeAsync(2100)
  expect(await read).toBe(answer)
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
