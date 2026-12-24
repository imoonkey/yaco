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
  it('reconnects at once when the page wakes, also while it waits after an error', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('EventSource', FakeSource)
    const { addSSEListener } = await import('../useSSE')
    addSSEListener('attention', () => {})
    sources[0].onerror!()
    expect(sources).toHaveLength(1)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sources).toHaveLength(2)
    vi.advanceTimersByTime(60_000) // the old timer makes no second stream
    expect(sources).toHaveLength(2)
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
