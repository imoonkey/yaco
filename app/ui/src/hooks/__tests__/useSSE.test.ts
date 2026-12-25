// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

const sources: FakeSource[] = []
class FakeSource extends EventTarget {
  static OPEN = 1
  static CLOSING = 2
  readyState = 1
  constructor() { super(); sources.push(this) }
  sent: string[] = []
  close() { this.readyState = 2 }
  send(data: string) { this.sent.push(data) }
  fail() { this.dispatchEvent(new Event('close')) }
  push(event: string, data = '') { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ event, data }) })) }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('useSSE', () => {
  it('reconnects at once when the page wakes or the network is back, also while it waits after an error', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSource)
    const { addSSEListener } = await import('../useSSE')
    addSSEListener('attention', () => {})
    const wakes = [
      () => document.dispatchEvent(new Event('visibilitychange')),
      () => window.dispatchEvent(new Event('online')),
    ]
    for (const wake of wakes) {
      const before = sources.length
      sources.at(-1)!.fail()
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
    vi.stubGlobal('WebSocket', FakeSource)
    const { addSSEListener } = await import('../useSSE')
    addSSEListener('attention', () => {})
    window.dispatchEvent(new Event('online'))
    const before = sources.length
    vi.advanceTimersByTime(18_000) // It never opens.
    expect(sources).toHaveLength(before + 1)

    sources.at(-1)!.dispatchEvent(new Event('open'))
    for (let n = 0; n < 4; n++) {
      vi.advanceTimersByTime(30_000)
      sources.at(-1)!.push('heartbeat')
    }
    expect(sources).toHaveLength(before + 1)
    vi.advanceTimersByTime(78_000) // The heartbeats stop.
    expect(sources).toHaveLength(before + 2)
  })

  it('finds a server that was away for a minute within 8 s', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(1)
    vi.stubGlobal('WebSocket', FakeSource)
    const { addSSEListener } = await import('../useSSE')
    addSSEListener('attention', () => {})
    for (let n = 0; n < 8; n++) {
      const before = sources.length
      sources.at(-1)!.fail()
      vi.advanceTimersByTime(8000)
      expect(sources).toHaveLength(before + 1)
    }
  })

  it('gives an event to its listeners at once, also in a hidden document', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSource)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const { addSSEListener } = await import('../useSSE')
    const got: unknown[] = []
    const remove = addSSEListener('attention', e => got.push(e.data))
    addSSEListener('chat', () => got.push('chat'))
    sources.at(-1)!.push('attention', '{"n":1}')
    expect(got).toEqual(['{"n":1}'])
    remove()
    vi.restoreAllMocks()
  })

  it('a refresh signal reaches the hooks of its project and worktree, and one with no scope all', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSource)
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
      for (const d of data) sources.at(-1)!.push(type, typeof d === 'string' ? d : JSON.stringify(d))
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

  it('asks a second time for all data only when the first socket failed or came late', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSource)
    vi.resetModules()
    const { useSSERefresh } = await import('../useSSE')
    let asked = 0
    renderHook(() => useSSERefresh('git', () => { asked++ }))
    const open = () => sources.at(-1)!.dispatchEvent(new Event('open'))
    vi.advanceTimersByTime(300)
    open()
    expect(asked).toBe(0)
    expect(JSON.parse(sources.at(-1)!.sent[0]).missedMs).toBeGreaterThanOrEqual(300)

    sources.at(-1)!.fail()
    vi.advanceTimersByTime(8000)
    open()
    expect(asked).toBe(1)
    expect(sources.at(-1)!.sent).toEqual([])
  })

  it('asks for the data at the wake, and only for the missed signals when the socket opens', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSource)
    vi.resetModules()
    const { useSSERefresh } = await import('../useSSE')
    let asked = 0
    renderHook(() => useSSERefresh('git', () => { asked++ }))
    sources.at(-1)!.dispatchEvent(new Event('open'))
    vi.advanceTimersByTime(100_000)
    const before = asked
    window.dispatchEvent(new Event('online'))
    expect(asked).toBe(before + 1)
    vi.advanceTimersByTime(400)
    sources.at(-1)!.dispatchEvent(new Event('open'))
    expect(asked).toBe(before + 1)
    expect(JSON.parse(sources.at(-1)!.sent[0]).missedMs).toBeCloseTo(2400, -1)
  })

  it('asks for all data when the first socket opens after a read failed, or too late for the memory of the server', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSource)
    for (const before of [(m: typeof import('../useSSE')) => m.readFailed(), () => vi.advanceTimersByTime(51_000)]) {
      vi.resetModules()
      const sse = await import('../useSSE')
      let asked = 0
      const { unmount } = renderHook(() => sse.useSSERefresh('git', () => { asked++ }))
      before(sse)
      sources.at(-1)!.dispatchEvent(new Event('open'))
      expect(asked).toBe(1)
      expect(sources.at(-1)!.sent).toEqual([])
      unmount()
    }
  })

  it('names the worktrees that it shows, each one time, at each change and to each new socket', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSource)
    vi.resetModules()
    const { useSSERefresh } = await import('../useSSE')
    const render = (channel: string, worktree: string | null) =>
      renderHook(props => useSSERefresh(channel, () => {}, { project: 'a', ...props }), { initialProps: { worktree } })
    const hooks = [render('git', '/a/one'), render('filetree', '/a/one'), render('tasks', null)]
    const open = () => sources.at(-1)!.dispatchEvent(new Event('open'))
    const named = () => sources.at(-1)!.sent.map(m => JSON.parse(m).shown).filter(Boolean)
    open()
    await Promise.resolve()
    const one = [{ project: 'a', worktree: '/a/one' }]
    const two = [{ project: 'a', worktree: '/a/two' }]
    expect(named().at(-1)).toEqual(one)

    for (const hook of hooks) hook.rerender({ worktree: '/a/two' })
    await Promise.resolve()
    expect(named().at(-1)).toEqual(two)
    sources.at(-1)!.fail()
    vi.advanceTimersByTime(8000)
    open()
    expect(named()).toEqual([two])

    for (const hook of hooks) hook.unmount()
    await Promise.resolve()
    expect(named()).toEqual([two, []])
  })

  it('drops the early answers of index.html when the socket opens before a hook took them', async () => {
    vi.stubGlobal('WebSocket', FakeSource)
    vi.resetModules()
    const { addSSEListener } = await import('../useSSE')
    window.__ahead = { '/sessions?project=a': Promise.resolve(new Response('[]')) }
    addSSEListener('chat', () => {})
    sources.at(-1)!.dispatchEvent(new Event('open'))
    expect(window.__ahead).toEqual({})
  })
})
