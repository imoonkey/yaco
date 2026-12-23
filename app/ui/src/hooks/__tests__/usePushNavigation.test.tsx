// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePushNavigation } from '../usePushNavigation'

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

  it('opens the session that the service worker names, and ignores other messages', () => {
    const serviceWorker = new EventTarget()
    vi.stubGlobal('navigator', { serviceWorker })
    const open = vi.fn()
    const { unmount } = renderHook(() => usePushNavigation(open))
    serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'other' } }))
    serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-session', project: 'p', session: 's' } }))
    unmount()
    serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-session', project: 'p', session: 't' } }))
    expect(open.mock.calls).toEqual([['p', 's']])
  })
})
