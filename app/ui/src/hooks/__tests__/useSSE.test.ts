// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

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
})
