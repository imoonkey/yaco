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
})
