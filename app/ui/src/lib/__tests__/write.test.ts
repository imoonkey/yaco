import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { answerPrompt, closeSession, interruptSession, renameSession, sendToSession } from '../../hooks/useApi'
import { ApiError } from '../apiError'
import { liveFetch } from '../liveFetch'
import { NoAnswerError, SESSION_LIMIT_MS, sureWrite, toastFailure, write, WRITE_LIMIT_MS } from '../write'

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

describe.each([
  ['send', () => sendToSession('a', 'hello', [])],
  ['answer', () => answerPrompt('a', 'id', { decision: 'allow' })],
  ['Stop', () => interruptSession('a')],
  ['answer in the bell', () => sureWrite('/api/attention/answer', { option: 0 }, SESSION_LIMIT_MS)],
])('the lost answer of a %s', (_what, call) => {
  const lost = () => Promise.reject(new TypeError('Failed to fetch'))
  const gives = (body: object) => () => Promise.resolve(Response.json(body))
  /** One reaction for each request; the last one stays. */
  function serve(...reactions: ((url: string, init?: RequestInit) => Promise<Response>)[]) {
    const fetch = vi.fn((url: string, init?: RequestInit) => (reactions.length > 1 ? reactions.shift()! : reactions[0]!)(url, init))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  const idOf = (request: unknown[]) => new Headers((request[1] as RequestInit).headers).get('X-Request-Id')

  it('comes from the server when the network is back, and nothing goes out twice', async () => {
    const fetch = serve(lost, lost, lost, gives({ answer: { status: 200, body: { inputHeld: false } } }))
    const end = vi.fn()
    void call().then(end)
    await vi.advanceTimersByTimeAsync(3000)
    expect(end).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(end).toHaveBeenCalled()
    const [sent, ...asked] = fetch.mock.calls
    expect(asked).toHaveLength(3)
    for (const [url, init] of asked) expect([url, init?.method]).toEqual([`/api/requests/${idOf(sent!)}`, 'DELETE'])
  })

  it('can be a refusal', async () => {
    serve(lost, gives({ answer: { status: 409, body: { error: 'busy' } } }))
    await expect(call()).rejects.toEqual(new ApiError(409, { error: 'busy' }))
  })

  it('is a refusal when it never arrived', async () => {
    serve(lost, gives({ knownMs: 60_000 }))
    await expect(call()).rejects.toEqual(new ApiError(408, { error: 'The connection was lost.' }))
  })

  it('is not known after a restart of the server', async () => {
    serve(() => new Promise((_, reject) => { setTimeout(() => reject(new TypeError('Failed to fetch')), 5000) }), gives({ knownMs: 3000 }))
    const end = vi.fn()
    void call().catch(end)
    await vi.advanceTimersByTimeAsync(5000)
    expect(end.mock.calls[0]![0]).toBeInstanceOf(NoAnswerError)
  })

  it('is not known after two minutes of a network that brings only other answers', async () => {
    const isOther = (url: string) => url === '/other'
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => (isOther(url) ? Promise.resolve(Response.json({})) : hang(url, init))))
    const reads = setInterval(() => void liveFetch('/other'), 4000)
    const end = vi.fn()
    void call().catch(end)
    await vi.advanceTimersByTimeAsync(125_000)
    expect(end).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(40_000)
    expect(end.mock.calls[0]![0]).toBeInstanceOf(NoAnswerError)
    clearInterval(reads)
  })

  it('is still asked for after the page was asleep during a question', async () => {
    let isBack = false
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (url === '/other') return Promise.resolve(Response.json({}))
      if (init?.method === 'POST') return Promise.reject(new TypeError('Failed to fetch'))
      return isBack ? Promise.resolve(Response.json({ answer: { status: 200, body: {} } })) : hang(url, init)
    }))
    const [end, fail] = [vi.fn(), vi.fn()]
    void call().then(end, fail)
    await vi.advanceTimersByTimeAsync(0)
    await liveFetch('/other')
    const now = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => now() + 300_000)
    isBack = true
    await vi.advanceTimersByTimeAsync(12_000)
    expect(fail).not.toHaveBeenCalled()
    expect(end).toHaveBeenCalled()
  })

  it('is waited for as long as there is no network', async () => {
    serve(lost)
    const end = vi.fn()
    void call().catch(end)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(end).not.toHaveBeenCalled()
  })

  it('is the first one when it comes while the page asks', async () => {
    let arrive = (_: Response) => {}
    serve(() => new Promise((resolve) => { arrive = resolve }), hang)
    const end = vi.fn()
    void call().then(end)
    await vi.advanceTimersByTimeAsync(11_000)
    arrive(Response.json({}))
    await vi.advanceTimersByTimeAsync(0)
    expect(end).toHaveBeenCalled()
  })

  it('is waited for when the server is too old to be asked', async () => {
    let arrive = (_: Response) => {}
    serve(() => new Promise((resolve) => { arrive = resolve }), () => Promise.resolve(Response.json({ error: 'no API route' }, { status: 404 })))
    const [end, fail] = [vi.fn(), vi.fn()]
    void call().then(end, fail)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(fail).not.toHaveBeenCalled()
    arrive(Response.json({}))
    await vi.advanceTimersByTimeAsync(0)
    expect(end).toHaveBeenCalled()
  })

  it('is asked for after 10 s on a connection that is dead without an error', async () => {
    const fetch = serve(hang, gives({ answer: { status: 200, body: {} } }))
    const end = vi.fn()
    void call().then(end)
    await vi.advanceTimersByTimeAsync(9999)
    expect(fetch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(end).toHaveBeenCalled()
  })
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
