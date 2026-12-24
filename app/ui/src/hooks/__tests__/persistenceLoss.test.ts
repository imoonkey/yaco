// @vitest-environment jsdom
// What must stay in localStorage when two windows show one project, when the page goes
// to the background, and when the storage is full.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'

vi.mock('../useSSE', () => ({ useSSERefresh: () => {}, addSSEListener: () => () => {} }))

import { useWorkspaceState } from '../useWorkspaceState'
import { loadDraftsByWorktree, loadPersistedState } from '../usePersistence'
import { useActiveWorktree } from '../useActiveWorktree'
import { draftsKey } from '../workspaceTypes'
import { editorTabPaths } from '../../workspace/panelLayoutModel'

const openWindow = () => renderHook(() => useWorkspaceState('p', '/p', null))
const savedDrafts = () => loadDraftsByWorktree('p', '/p')['/p'] ?? {}
const savedTabs = () => editorTabPaths(loadPersistedState('p').panelLayout.desktop)

/** A browser that refuses a value of more than `limit` characters. */
function limitStorage(limit: number) {
  const setItem = Storage.prototype.setItem
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (value.length > limit) throw new DOMException('full', 'QuotaExceededError')
    setItem.call(this, key, value)
  })
}

beforeEach(() => { vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {}))) })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })

describe('two windows on one project', () => {
  it('a window that closes keeps the draft that the other one wrote', () => {
    const idle = openWindow()
    const busy = openWindow()
    act(() => { busy.result.current.updateFileDraft('a.ts', 'typed') })
    busy.unmount()
    idle.unmount()
    expect(savedDrafts()['a.ts']?.draft).toBe('typed')
  })

  it('a window that closes does not bring back a draft that the other one discarded', () => {
    const first = openWindow()
    act(() => { first.result.current.updateFileDraft('a.ts', 'typed') })
    first.unmount()
    const idle = openWindow()
    const busy = openWindow()
    act(() => { busy.result.current.onDeletePath('a.ts', null) })
    busy.unmount()
    idle.unmount()
    expect(savedDrafts()).toEqual({})
  })

  it('a window without a change keeps the tabs that the other one opened', () => {
    const idle = openWindow()
    const busy = openWindow()
    act(() => { busy.result.current.openFileRouted('a.ts') })
    busy.unmount()
    idle.unmount()
    expect(savedTabs()).toEqual(['a.ts'])
  })
})

it('a page that goes to the background saves at once', () => {
  const { result } = openWindow()
  act(() => { result.current.openFileRouted('a.ts'); result.current.updateFileDraft('a.ts', 'typed') })
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  document.dispatchEvent(new Event('visibilitychange'))
  expect(savedDrafts()['a.ts']?.draft).toBe('typed')
  expect(savedTabs()).toEqual(['a.ts'])
})

describe('full storage', () => {
  it('a draft that does not fit leaves the other drafts', () => {
    const { result, unmount } = openWindow()
    act(() => { result.current.updateFileDraft('a.ts', 'typed') })
    limitStorage(5000)
    act(() => { result.current.updateFileDraft('big.ts', 'x'.repeat(6000)) })
    unmount()
    expect(Object.keys(savedDrafts())).toEqual(['a.ts'])
  })

  it('unsaved text stays before a scroll position', () => {
    const entry = (draft: string | null, updatedAt: number) => ({ draft, baseRevision: 1, viewportLine: 9, updatedAt })
    localStorage.setItem(draftsKey('p'), JSON.stringify({ '/wt': { 'text.ts': entry('typed', 1), 'scrolled.ts': entry(null, 2) } }))
    const { result, unmount } = openWindow()
    limitStorage(230)
    act(() => { result.current.updateFileDraft('new.ts', 'typed later') })
    unmount()
    expect(Object.values(loadDraftsByWorktree('p', '/p')).flatMap(Object.keys).sort()).toEqual(['new.ts', 'text.ts'])
  })

  it('writes a draft that did not fit when there is space again', () => {
    const { result, unmount } = openWindow()
    limitStorage(20)
    act(() => { result.current.updateFileDraft('a.ts', 'typed') })
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(savedDrafts()).toEqual({})
    vi.restoreAllMocks()
    unmount()
    expect(savedDrafts()['a.ts']?.draft).toBe('typed')
  })

  it('a selected worktree stays on screen', () => {
    const { result } = renderHook(() => useActiveWorktree('p'))
    limitStorage(3)
    act(() => { result.current.setActiveWorktree('/p/wt') })
    expect(result.current.activeWorktree).toBe('/p/wt')
  })
})
