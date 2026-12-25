// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let serviceWorker: EventTarget
let usePushNavigation: typeof import('../usePushNavigation').usePushNavigation
const send = (data: object) => serviceWorker.dispatchEvent(new MessageEvent('message', { data }))

beforeEach(async () => {
  serviceWorker = new EventTarget()
  vi.stubGlobal('navigator', { serviceWorker })
  vi.resetModules()
  ;({ usePushNavigation } = await import('../usePushNavigation'))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

describe('usePushNavigation', () => {
  it('opens the session of the URL once, and removes only its own parameters', () => {
    window.history.replaceState(null, '', '/?panelTree=1&project=my%20proj&session=worker')
    const open = vi.fn()
    const { rerender } = renderHook(() => usePushNavigation(open))
    rerender()
    expect(open.mock.calls).toEqual([['my proj', 'worker']])
    expect(window.location.search).toBe('?panelTree=1')
  })

  it('an empty session is that of a notification about several', () => {
    window.history.replaceState(null, '', '/?project=p&session=')
    const open = vi.fn()
    renderHook(() => usePushNavigation(open))
    expect(open.mock.calls).toEqual([['p', '']])
    expect(window.location.search).toBe('')
  })

  it('opens the session that the service worker names, and ignores other messages', () => {
    const open = vi.fn()
    renderHook(() => usePushNavigation(open))
    send({ type: 'other' })
    send({ type: 'open-session', project: 'p', session: 's' })
    expect(open.mock.calls).toEqual([['p', 's']])
  })

  it('keeps a tap that comes before the app is mounted, and opens it once', () => {
    send({ type: 'open-session', project: 'p', session: 'early' })
    const open = vi.fn()
    renderHook(() => usePushNavigation(open)).unmount()
    renderHook(() => usePushNavigation(open))
    expect(open.mock.calls).toEqual([['p', 'early']])
  })
})
