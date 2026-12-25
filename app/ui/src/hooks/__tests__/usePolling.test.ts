// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, act, cleanup, waitFor } from '@testing-library/react'

// Capture the SSE refresh callback so we can fire it manually
let sseCallback: (() => void) | null = null
vi.mock('../useSSE', () => ({
  readFailed: () => {},
  useSSERefresh: (_channel: string, cb: () => void) => { sseCallback = cb },
}))

const { useFileTree, useGitStatus, usePolling, useProjects, useSessions } = await import('../useApi')

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  sseCallback = null
})

describe('usePolling', () => {
  it('shows each answer while signals come faster than the answers, one request at a time', async () => {
    const resolvers: Array<(v: unknown) => void> = []
    vi.stubGlobal('fetch', vi.fn(() => {
      return new Promise(resolve => {
        resolvers.push((data: unknown) => {
          resolve({ ok: true, json: () => Promise.resolve(data) })
        })
      })
    }))

    const { result } = renderHook(() => useProjects())
    for (let n = 0; n < 3; n++) {
      act(() => { sseCallback?.(); sseCallback?.() })
      expect(resolvers).toHaveLength(n + 1)
      await act(async () => { resolvers[n]([{ name: `answer-${n}` }]) })
      expect(result.current.data).toEqual([{ name: `answer-${n}` }])
    }
  })

  it('shows nothing of the old worktree after a switch', async () => {
    const answers: Array<() => void> = []
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise(resolve => {
      answers.push(() => resolve({ ok: true, json: async () => ({ changes: [{ path: url, status: 'M' }], stale: false }) }))
    })))
    const { result, rerender } = renderHook(({ worktree }) => useGitStatus('p', worktree), { initialProps: { worktree: '/a' } })
    await act(async () => { answers[0]() })
    expect(result.current.data?.changes[0].path).toContain('%2Fa')
    rerender({ worktree: '/b' })
    expect(result.current).toMatchObject({ data: null, loading: true })
    await act(async () => { answers[1]() })
    expect(result.current.data?.changes[0].path).toContain('%2Fb')
    expect(result.current.loading).toBe(false)
  })

  it('starts with the last answer for its key, and says when the answer of now is there', async () => {
    let answer!: (names: string[]) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => {
      answer = names => resolve({ ok: true, json: async () => names.map(name => ({ name })) })
    })))
    const { result, rerender } = renderHook(({ project }) => useSessions(project), { initialProps: { project: 'kept-a' } })
    await act(async () => { answer(['one']) })
    rerender({ project: 'kept-b' })
    expect(result.current).toMatchObject({ data: null, current: false })
    await act(async () => { answer(['other']) })

    rerender({ project: 'kept-a' })
    expect(result.current).toMatchObject({ data: [{ name: 'one' }], current: false, loading: true })
    await act(async () => { answer(['two']) })
    expect(result.current).toMatchObject({ data: [{ name: 'two' }], current: true, loading: false })
  })

  it('an answer with the same content keeps the data and does not render', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [{ name: 'same' }] })))
    let renders = 0
    const { result } = renderHook(() => { renders++; return useProjects() })
    await waitFor(() => expect(result.current.data).toEqual([{ name: 'same' }]))
    const { data } = result.current
    await act(async () => { sseCallback?.() }) // React can render once before it bails out.
    const before = renders
    await act(async () => { sseCallback?.() })
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(result.current.data).toBe(data)
    expect(renders).toBe(before)
  })

  it('SSE refresh triggers a new fetch call', async () => {
    let callCount = 0
    vi.stubGlobal('fetch', vi.fn(() => {
      callCount++
      const n = callCount
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve([{ name: `result-${n}` }]),
      })
    }))

    const { result } = renderHook(() => useProjects())

    // Wait for initial fetch
    await waitFor(() => expect(result.current.data).toEqual([{ name: 'result-1' }]))
    expect(callCount).toBe(1)

    // Fire SSE
    await act(async () => { sseCallback?.() })

    await waitFor(() => expect(result.current.data).toEqual([{ name: 'result-2' }]))
    expect(callCount).toBe(2)
  })

  it('skips fetch when document is hidden (tab-hidden suppression)', async () => {
    let callCount = 0
    vi.stubGlobal('fetch', vi.fn(() => {
      callCount++
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve([{ name: `result-${callCount}` }]),
      })
    }))

    const { result } = renderHook(() => useProjects())

    // Initial fetch fires (document.hidden is false by default in jsdom)
    await waitFor(() => expect(result.current.data).toEqual([{ name: 'result-1' }]))
    const countAfterInit = callCount

    // Simulate tab going hidden
    Object.defineProperty(document, 'hidden', { value: true, writable: true, configurable: true })

    // SSE refresh while hidden — should skip
    await act(async () => { sseCallback?.() })

    // No new fetch should have fired
    expect(callCount).toBe(countAfterInit)

    // Restore
    Object.defineProperty(document, 'hidden', { value: false, writable: true, configurable: true })
  })

  it('gives each answer to onAnswer, also an equal one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [] })))
    const onAnswer = vi.fn()
    renderHook(() => useSessions('p', onAnswer))
    await waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(1))
    await act(async () => { sseCallback?.() })
    expect(onAnswer).toHaveBeenCalledTimes(2)
  })

  it('drops an answer that comes after the limit', async () => {
    vi.useFakeTimers()
    try {
      const resolvers: Array<(v: string) => void> = []
      const fetcher = () => new Promise<string>(resolve => { resolvers.push(resolve) })
      const { result } = renderHook(() => usePolling(fetcher, 60_000))
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
      expect(result.current).toMatchObject({ data: null, loading: false, error: expect.any(Error) })
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
      await act(async () => { resolvers[1]('new') })
      await act(async () => { resolvers[0]('old') })
      expect(result.current).toMatchObject({ data: 'new', error: null })
    } finally {
      vi.useRealTimers()
    }
  })

  it('loads when a document that was hidden at the mount is shown', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [{ name: 'a' }] })))
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const { result } = renderHook(() => useProjects())
    expect(fetch).not.toHaveBeenCalled()
    expect(result.current.loading).toBe(true)
    hidden.mockReturnValue(false)
    await act(async () => { sseCallback?.() }) // The stream opens again.
    expect(result.current).toMatchObject({ data: [{ name: 'a' }], loading: false })
  })
})

describe('useFileTree refresh', () => {
  const file = (name: string) => ({ name, path: name, type: 'file' as const })
  const setup = async (initial: { project: string }) => {
    const pending: Array<{ url: string; answer: (names: string[]) => Promise<void> }> = []
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise(resolve => {
      pending.push({ url, answer: names => act(async () => { resolve({ ok: true, json: async () => names.map(file) }) }) })
    })))
    const hook = renderHook(({ project }) => useFileTree(project), { initialProps: initial })
    await pending[0].answer(['a', 'b'])
    return { pending, ...hook, names: () => hook.result.current.data?.map(node => node.name) }
  }

  it('runs one cycle at a time, and none in a hidden document', async () => {
    const { pending, names } = await setup({ project: 'p' })
    await act(async () => { sseCallback?.(); sseCallback?.(); sseCallback?.() })
    expect(pending).toHaveLength(2)
    await pending[1].answer(['a'])
    expect(names()).toEqual(['a'])
    expect(pending).toHaveLength(3)
    await pending[2].answer(['c'])
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    await act(async () => { sseCallback?.() })
    expect(pending).toHaveLength(3)
  })

  it('a cycle from before an optimistic change does not bring a deleted file back', async () => {
    const { pending, result, names } = await setup({ project: 'p' })
    await act(async () => { sseCallback?.() })
    act(() => { result.current.patchTree(tree => tree!.filter(node => node.name !== 'a')) })
    await pending[1].answer(['a', 'b'])
    expect(names()).toEqual(['b'])
  })

  it('a waiting cycle of the project before sends no request', async () => {
    const { pending, rerender } = await setup({ project: 'one' })
    await act(async () => { sseCallback?.(); sseCallback?.() })
    rerender({ project: 'two' })
    await pending[1].answer(['a'])
    expect(pending.slice(2).map(request => request.url)).toEqual(['/api/files/two'])
  })
})
