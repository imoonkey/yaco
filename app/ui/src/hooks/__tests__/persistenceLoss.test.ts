// @vitest-environment jsdom
// What must stay in localStorage when two windows show one project, when the page goes
// to the background, and when the storage is full.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: toastError }) }))
vi.mock('../useSSE', () => ({ readFailed: () => {}, useSSERefresh: () => {}, addSSEListener: () => () => {} }))

import { useWorkspaceState } from '../useWorkspaceState'
import { loadDraftsByWorktree, loadPersistedState } from '../usePersistence'
import { useActiveWorktree } from '../useActiveWorktree'
import { draftsKey } from '../workspaceTypes'
import { editorTabPaths } from '../../workspace/panelLayoutModel'

const openWindow = () => renderHook(() => useWorkspaceState('p', '/p', null))
/** Accept Disk of a file with the text `disk`. */
const discard = async (w: ReturnType<typeof openWindow>) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ content: 'disk', revision: 1 }))))
  await act(async () => { w.result.current.acceptDisk('a.ts') })
}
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
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); toastError.mockClear() })

describe('two windows on one project', () => {
  it('a window that closes keeps the draft that the other one wrote', () => {
    const idle = openWindow()
    const busy = openWindow()
    act(() => { busy.result.current.updateFileDraft('a.ts', 'typed') })
    busy.unmount()
    idle.unmount()
    expect(savedDrafts()['a.ts']?.draft).toBe('typed')
  })

  it('a window that closes does not bring back a draft that the other one discarded', async () => {
    const first = openWindow()
    act(() => { first.result.current.updateFileDraft('a.ts', 'typed') })
    first.unmount()
    const idle = openWindow()
    const busy = openWindow()
    await discard(busy)
    busy.unmount()
    idle.unmount()
    expect(savedDrafts()).toEqual({})
  })

  const scroll = (w: ReturnType<typeof openWindow>) => act(() => { w.result.current.updateFileViewport('a.ts', 40) })
  const type = (w: ReturnType<typeof openWindow>, text: string) => act(() => { w.result.current.updateFileDraft('a.ts', text) })
  const save = () => { act(() => { window.dispatchEvent(new Event('pagehide')) }) }

  it.each([['clean', null], ['with an older draft', 'v1']])('a scroll in the other window keeps the new text (%s)', (_, before) => {
    if (before) { const first = openWindow(); type(first, before); first.unmount() }
    const other = openWindow()
    act(() => { other.result.current.openFileRouted('a.ts') })
    const busy = openWindow()
    type(busy, 'v2')
    busy.unmount()
    scroll(other)
    other.unmount()
    expect(savedDrafts()['a.ts']).toMatchObject({ draft: 'v2', viewportLine: 40 })
  })

  it('a new time of the file on disk keeps the new text of the other window', async () => {
    const first = openWindow()
    act(() => { first.result.current.openFileRouted('a.ts') })
    type(first, 'v1')
    first.unmount()
    let answer = (_: Response) => {}
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise<Response>(resolve => { if (url.includes('a.ts')) answer = resolve })))
    const other = openWindow()
    const answerOther = answer
    const busy = openWindow()
    type(busy, 'v2')
    busy.unmount()
    await act(async () => { answerOther(new Response(JSON.stringify({ content: 'v1', revision: 7 }))) })
    act(() => { other.result.current.updateFileDraft('a.ts', 'v1') })
    other.unmount()
    expect(savedDrafts()['a.ts']?.draft).toBe('v2')
  })

  it('a tab that closes in the other window keeps the new text', () => {
    const other = openWindow()
    act(() => { other.result.current.openFileRouted('a.ts') })
    scroll(other)
    save()
    const busy = openWindow()
    type(busy, 'v2')
    busy.unmount()
    act(() => { other.result.current.onDeletePath('a.ts', null) })
    other.unmount()
    expect(savedDrafts()['a.ts']).toMatchObject({ draft: 'v2', viewportLine: 1 })
  })

  it('a save in the other window keeps the unsaved text of this one', async () => {
    const answers: ((r: Response) => void)[] = []
    vi.stubGlobal('fetch', vi.fn((_: string, init?: RequestInit) => init?.method === 'PUT'
      ? Promise.resolve(new Response(JSON.stringify({ revision: 2 })))
      : new Promise<Response>(resolve => { answers.push(resolve) })))
    const answer = (content: string, revision: number) => act(async () => { answers.splice(0).forEach(done => done(new Response(JSON.stringify({ content, revision })))) })
    const mine = openWindow()
    const other = openWindow()
    act(() => { mine.result.current.openFileRouted('a.ts'); other.result.current.openFileRouted('a.ts') })
    await answer('old', 1)
    type(mine, 'my text')
    save()
    type(other, 'other text')
    save()
    await act(async () => { await other.result.current.saveFile('a.ts', 'other text') })
    save()
    act(() => { mine.result.current.openFileRouted('a.ts') })
    await answer('other text', 2)
    expect(mine.result.current.conflictTabs.has('a.ts')).toBe(true)
    mine.unmount()
    expect(savedDrafts()['a.ts']?.draft).toBe('my text')
  })

  it('a discard in the other window keeps the unsaved text that was typed in this one', async () => {
    const mine = openWindow()
    type(mine, 'my text')
    save()
    const other = openWindow()
    await discard(other)
    other.unmount()
    expect(savedDrafts()).toEqual({})
    mine.unmount()
    expect(savedDrafts()['a.ts']?.draft).toBe('my text')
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

it('a page that unloads saves at once', () => {
  const { result } = openWindow()
  act(() => { result.current.updateFileDraft('a.ts', 'typed') })
  window.dispatchEvent(new Event('pagehide'))
  expect(savedDrafts()['a.ts']?.draft).toBe('typed')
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

  it('tries a migrated draft again that did not fit', () => {
    localStorage.setItem('yaco-drafts:p:wt:/wt', JSON.stringify({ files: { 'a.ts': { draft: 'old', baseRevision: 1, viewportLine: 1, updatedAt: 1 } } }))
    limitStorage(20)
    const { result, unmount } = openWindow()
    vi.restoreAllMocks()
    act(() => { result.current.updateFileDraft('b.ts', 'typed') })
    unmount()
    expect(loadDraftsByWorktree('p', '/p')['/wt']?.['a.ts']?.draft).toBe('old')
  })

  it('keeps what another window typed later when the draft is cleared here', () => {
    const { result, unmount } = openWindow()
    act(() => { result.current.updateFileDraft('a.ts', 'old') })
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    localStorage.setItem(draftsKey('p'), JSON.stringify({ '/p': { 'a.ts': { draft: 'new', baseRevision: 1, viewportLine: 1, updatedAt: 2 } } }))
    act(() => { result.current.dropDraft('a.ts', '/p', 'other') })
    expect(result.current.files['a.ts']?.draft).toBe('old')
    act(() => { result.current.dropDraft('a.ts', '/p', 'old') })
    unmount()
    expect(savedDrafts()['a.ts']?.draft).toBe('new')
  })

  it('names a file that did not fit one time, with few writes', () => {
    const { result } = openWindow()
    limitStorage(5000)
    const flush = (change: () => void) => { act(change); act(() => { window.dispatchEvent(new Event('pagehide')) }) }
    for (let i = 0; i < 60; i++) act(() => { result.current.updateFileDraft(`${i}.ts`, 'y'.repeat(300)) })
    flush(() => {})
    const writes = vi.mocked(Storage.prototype.setItem).mock.calls.length
    expect(writes).toBeLessThan(20)
    expect(Object.keys(savedDrafts()).length).toBeGreaterThan(9)
    flush(() => { result.current.updateFileDraft('59.ts', 'z'.repeat(300)) })
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  it('names a file of the other window that leaves the storage', () => {
    const { result, unmount } = openWindow()
    const theirs = { draft: 'y'.repeat(300), baseRevision: 1, viewportLine: 1, updatedAt: 1 }
    localStorage.setItem(draftsKey('p'), JSON.stringify({ '/p': { 'b.ts': theirs } }))
    limitStorage(500)
    act(() => { result.current.updateFileDraft('a.ts', 'x'.repeat(300)); result.current.updateFileDraft('big.ts', 'x'.repeat(600)) })
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(Object.keys(savedDrafts())).toEqual(['a.ts'])
    act(() => { result.current.updateFileDraft('big.ts', 'z'.repeat(600)) })
    unmount()
    expect(toastError).toHaveBeenCalledTimes(1) // Not replaced by one that names only big.ts.
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('b.ts'), expect.anything())
  })

  it('a selected worktree stays on screen', () => {
    const { result } = renderHook(() => useActiveWorktree('p'))
    limitStorage(3)
    act(() => { result.current.setActiveWorktree('/p/wt') })
    expect(result.current.activeWorktree).toBe('/p/wt')
  })
})
