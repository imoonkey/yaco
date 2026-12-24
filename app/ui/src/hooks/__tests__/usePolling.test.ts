// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, act, cleanup, waitFor } from '@testing-library/react'

// Capture the SSE refresh callback so we can fire it manually
let sseCallback: (() => void) | null = null
vi.mock('../useSSE', () => ({
  useSSERefresh: (_channel: string, cb: () => void) => { sseCallback = cb },
}))

vi.mock('../../lib/apiError', () => ({
  ApiError: class extends Error {
    status: number
    body: unknown
    constructor(status: number, body: unknown) {
      super(`ApiError ${status}`)
      this.status = status
      this.body = body
    }
  },
}))

const { useProjects } = await import('../useApi')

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

  it('an answer with the same content keeps the data and does not render', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [{ name: 'same' }] })))
    let renders = 0
    const { result } = renderHook(() => { renders++; return useProjects() })
    await waitFor(() => expect(result.current.data).toEqual([{ name: 'same' }]))
    const { data } = result.current
    const before = renders
    await act(async () => { sseCallback?.() })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(result.current.data).toBe(data)
    expect(renders).toBeLessThanOrEqual(before + 1) // React can render once more before it bails out.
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
})
