// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

const sources: FakeSource[] = []
class FakeSource extends EventTarget {
  static CLOSED = 2
  readyState = 1
  onerror: (() => void) | null = null
  constructor() { super(); sources.push(this) }
  close() { this.readyState = 2 }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('useSSE', () => {
  it('reconnects at once when the page wakes or the network is back, also while it waits after an error', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('EventSource', FakeSource)
    const { addSSEListener } = await import('../useSSE')
    addSSEListener('attention', () => {})
    const wakes = [
      () => document.dispatchEvent(new Event('visibilitychange')),
      () => window.dispatchEvent(new Event('online')),
    ]
    for (const wake of wakes) {
      const before = sources.length
      sources.at(-1)!.onerror!()
      expect(sources).toHaveLength(before)
      wake()
      expect(sources).toHaveLength(before + 1)
      sources.at(-1)!.dispatchEvent(new Event('open'))
      vi.advanceTimersByTime(60_000) // the old timer makes no second stream
      expect(sources).toHaveLength(before + 1)
    }
  })

  it('replaces a stream that hangs with no error', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(1)
    vi.stubGlobal('EventSource', FakeSource)
    const { addSSEListener } = await import('../useSSE')
    addSSEListener('attention', () => {})
    window.dispatchEvent(new Event('online'))
    const before = sources.length
    vi.advanceTimersByTime(18_000) // It never opens.
    expect(sources).toHaveLength(before + 1)

    sources.at(-1)!.dispatchEvent(new Event('open'))
    for (let n = 0; n < 4; n++) {
      vi.advanceTimersByTime(30_000)
      sources.at(-1)!.dispatchEvent(new Event('heartbeat'))
    }
    expect(sources).toHaveLength(before + 1)
    vi.advanceTimersByTime(78_000) // The heartbeats stop.
    expect(sources).toHaveLength(before + 2)
  })

  it('finds a server that was away for a minute within 8 s', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(1)
    vi.stubGlobal('EventSource', FakeSource)
    const { addSSEListener } = await import('../useSSE')
    addSSEListener('attention', () => {})
    for (let n = 0; n < 8; n++) {
      const before = sources.length
      sources.at(-1)!.onerror!()
      vi.advanceTimersByTime(8000)
      expect(sources).toHaveLength(before + 1)
    }
  })

  it('a refresh signal reaches the hooks of its project and worktree, and one with no scope all', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('EventSource', FakeSource)
    const { useSSERefresh } = await import('../useSSE')
    const fired: string[] = []
    const scopes = {
      primary: { project: 'a', worktree: null },
      wt: { project: 'a', worktree: '/a/wt' },
      list: { project: 'a' },
      other: { project: 'b', worktree: null },
      all: undefined,
    }
    for (const [name, scope] of Object.entries(scopes)) renderHook(() => useSSERefresh('git', () => { fired.push(name) }, scope))
    const after = (type: string, ...data: unknown[]) => {
      fired.length = 0
      for (const d of data) sources.at(-1)!.dispatchEvent(new MessageEvent(type, { data: typeof d === 'string' ? d : JSON.stringify(d) }))
      vi.advanceTimersByTime(150)
      return [...fired]
    }
    const signal = (...list: unknown[]) => ({ channel: 'git', scopes: list })

    expect(after('refresh', 'git')).toEqual(['primary', 'wt', 'list', 'other', 'all']) // an old server
    expect(after('refresh:scoped', signal({ project: 'a' }))).toEqual(['primary', 'wt', 'list', 'all'])
    expect(after('refresh:scoped', signal({ project: 'a', worktree: '/a/wt' }))).toEqual(['wt', 'list', 'all'])
    expect(after('refresh:scoped', signal({ project: 'c' }, { project: 'b' }))).toEqual(['other', 'all'])
    // Two projects in one debounce window: neither signal is lost.
    expect(after('refresh:scoped', signal({ project: 'a' }), signal({ project: 'b' })).sort())
      .toEqual(['all', 'all', 'list', 'other', 'primary', 'wt'])
  })
})
