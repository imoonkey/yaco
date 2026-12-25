// @vitest-environment jsdom
//
// Per-worktree file-state projection (design §P3 file-content keying). These pin
// the load-bearing contract directly on useFileState:
//   1. `files` / `filesRef.current` project the ACTIVE worktree's bucket, so every
//      relpath consumer sees the selected worktree transparently; a draft is kept
//      per worktree and restored on return.
//   2. a content fetch that resolves AFTER a worktree switch is dropped — worktree
//      A's bytes never leak into worktree B's view (the captured-worktree + abort
//      race guard is the whole point).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act, cleanup, waitFor } from '@testing-library/react'

// useFileState wires useSSERefresh (opens a WebSocket). Stub it and
// capture the 'filetree' callback so a test can drive an SSE refetch manually.
let sseCallback: (() => void) | null = null
vi.mock('../useSSE', () => ({
  readFailed: () => {},
  useSSERefresh: (_channel: string, cb: () => void) => { sseCallback = cb },
  addSSEListener: () => () => {},
}))

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError, dismiss: () => {} } }))

import { useFileState } from '../useFileState'
import type { PersistedDraftsByWorktree } from '../workspaceTypes'

const PROJECT_PATH = '/repo/proj'
const NO_DRAFTS: PersistedDraftsByWorktree = {}

beforeEach(() => {
  // Default: nothing in flight. Individual tests that need deferred control re-stub.
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sseCallback = null })

function mount(openTabs: string[]) {
  const openTabsRef = { current: openTabs }
  return renderHook(
    ({ wt }: { wt: string | null }) => useFileState('proj', PROJECT_PATH, wt, NO_DRAFTS, openTabsRef),
    { initialProps: { wt: null as string | null } },
  )
}

describe('useFileState active-worktree projection', () => {
  it('projects the active bucket via files + filesRef; drafts are per-worktree and restored on return', () => {
    const { result, rerender } = mount([])

    // Edit on the primary view (worktree = null).
    act(() => { result.current.updateDraft('a.ts', 'primary-edit') })
    expect(result.current.files['a.ts'].draft).toBe('primary-edit')
    // filesRef.current is the SAME projection object every relpath consumer reads.
    expect(result.current.filesRef.current).toBe(result.current.files)
    expect(result.current.filesRef.current['a.ts'].draft).toBe('primary-edit')
    expect(result.current.dirtyTabs.has('a.ts')).toBe(true)

    // Switch to worktree B: its bucket is empty — A's draft is NOT visible here.
    rerender({ wt: '/wt/B' })
    expect(result.current.files['a.ts']).toBeUndefined()
    expect(result.current.filesRef.current).toBe(result.current.files)
    expect(result.current.dirtyTabs.has('a.ts')).toBe(false)

    // Edit a different path on B — it lands in B's bucket only.
    act(() => { result.current.updateDraft('b.ts', 'b-edit') })
    expect(result.current.files['b.ts'].draft).toBe('b-edit')
    expect(result.current.files['a.ts']).toBeUndefined()

    // Return to primary: A's draft is restored; B's draft is not visible.
    rerender({ wt: null })
    expect(result.current.files['a.ts'].draft).toBe('primary-edit')
    expect(result.current.files['b.ts']).toBeUndefined()
    expect(result.current.dirtyTabs.has('a.ts')).toBe(true)
  })

  it('drops a content fetch that resolves after a worktree switch (no cross-worktree leak)', async () => {
    type Pending = { url: string; resolve: (data: unknown) => void }
    const pending: Pending[] = []
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise(res => {
      pending.push({ url: String(url), resolve: (data) => res({ ok: true, status: 200, json: () => Promise.resolve(data) }) })
    })))

    const openTabs = ['a.ts']
    const openTabsRef = { current: openTabs }
    const { result, rerender } = renderHook(
      ({ wt }: { wt: string | null }) => useFileState('proj', PROJECT_PATH, wt, NO_DRAFTS, openTabsRef),
      { initialProps: { wt: null as string | null } },
    )

    // Mount hydration issued a content fetch for the primary view (no ?worktree=).
    await waitFor(() => expect(pending.some(p => p.url.includes('/content') && !p.url.includes('worktree='))).toBe(true))
    const primaryFetch = pending.find(p => p.url.includes('/content') && !p.url.includes('worktree='))!

    // Switch to worktree B before the primary fetch resolves — re-fetches for B.
    rerender({ wt: '/wt/B' })
    await waitFor(() => expect(pending.some(p => p.url.includes('/content') && p.url.includes('worktree='))).toBe(true))
    const bFetch = pending.find(p => p.url.includes('/content') && p.url.includes('worktree='))!

    // B resolves first → its bytes are shown.
    await act(async () => { bFetch.resolve({ content: 'B-bytes', revision: 2 }) })
    expect(result.current.files['a.ts'].serverContent).toBe('B-bytes')

    // The stale primary fetch resolves LAST — it must be dropped, not leaked into B.
    await act(async () => { primaryFetch.resolve({ content: 'PRIMARY-bytes', revision: 1 }) })
    expect(result.current.files['a.ts'].serverContent).toBe('B-bytes')

    // Returning to primary re-fetches (re-entry), proving the drop didn't strand it.
    rerender({ wt: null })
    await waitFor(() =>
      expect(pending.filter(p => p.url.includes('/content') && !p.url.includes('worktree=')).length).toBe(2),
    )
  })

  it('drops a stale SSE refetch after a switch', async () => {
    type Pending = { url: string; resolve: (data: unknown) => void }
    const pending: Pending[] = []
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise(res => {
      pending.push({ url: String(url), resolve: (data) => res({ ok: true, status: 200, json: () => Promise.resolve(data) }) })
    })))
    const grab = (pred: (u: string) => boolean): Pending => {
      const i = pending.findIndex(p => pred(p.url))
      if (i < 0) throw new Error('no pending fetch matched')
      return pending.splice(i, 1)[0]
    }

    const openTabs = ['a.ts']
    const openTabsRef = { current: openTabs }
    const { result, rerender } = renderHook(
      ({ wt }: { wt: string | null }) => useFileState('proj', PROJECT_PATH, wt, NO_DRAFTS, openTabsRef),
      { initialProps: { wt: null as string | null } },
    )

    // Settle the primary mount hydration so it isn't confused with the SSE refetch.
    await waitFor(() => expect(pending.some(p => !p.url.includes('worktree='))).toBe(true))
    await act(async () => { grab(u => !u.includes('worktree=')).resolve({ content: 'P0', revision: 1 }) })

    // Fire an SSE refetch on the PRIMARY view and hold it open.
    act(() => { sseCallback?.() })
    await waitFor(() => expect(pending.some(p => !p.url.includes('worktree='))).toBe(true))
    const staleSseRefetch = grab(u => !u.includes('worktree='))

    // Switch to B and resolve B's hydration → B's bytes are shown.
    rerender({ wt: '/wt/B' })
    await waitFor(() => expect(pending.some(p => p.url.includes('worktree='))).toBe(true))
    await act(async () => { grab(u => u.includes('worktree=')).resolve({ content: 'B-bytes', revision: 9 }) })
    expect(result.current.files['a.ts'].serverContent).toBe('B-bytes')

    // The stale primary SSE refetch resolves LAST — it must be dropped.
    await act(async () => { staleSseRefetch.resolve({ content: 'STALE-primary', revision: 12 }) })
    expect(result.current.files['a.ts'].serverContent).toBe('B-bytes')
  })

  it.each([
    ['404', () => new Response(null, { status: 404 })],
    ['error', () => new Response(null, { status: 500 })],
  ])('drops a late %s of a refetch from before a switch away and back', async (_name, failure) => {
    const pending: ((res: Response) => void)[] = []
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { pending.push(resolve) })))
    const answer = (res: Response) => act(async () => { pending.shift()!(res) })
    const { result, rerender } = mount(['a.ts'])
    await answer(Response.json({ content: 'v1', revision: 1 }))

    act(() => { sseCallback!() })
    const lateRead = pending.shift()!
    rerender({ wt: '/wt/B' })
    await answer(Response.json({ content: 'B', revision: 1 }))
    rerender({ wt: null })
    await answer(Response.json({ content: 'v2', revision: 2 }))

    await act(async () => { lateRead(failure()) })
    expect(result.current.files['a.ts']).toMatchObject({ status: 'clean', serverContent: 'v2', loadError: null })
  })

  // #3a (design code-review_p3-persistence-schema #3a): accept-disk is an explicit
  // action on a captured (worktree, path). Under the no-remount flip there is no reload
  // to recover a dropped accept, so it must complete into the CAPTURED bucket even when
  // the user switches worktrees before the disk read resolves. It rides a mount-lifetime
  // controller, not the per-worktree epoch — the switch neither aborts it nor fails a
  // captured-key guard.
  it('retargets and removes drafts only in the worktree of the rename or the delete', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    const openTabsRef = { current: [] as string[] }
    const { result, rerender } = renderHook(
      ({ wt }: { wt: string | null }) => useFileState('proj', PROJECT_PATH, wt, NO_DRAFTS, openTabsRef),
      { initialProps: { wt: null as string | null } },
    )
    act(() => { result.current.updateDraft('a.ts', 'primary'); result.current.updateViewport('c.ts', 2) })
    rerender({ wt: '/wt/B' })
    act(() => { result.current.updateDraft('a.ts', 'other'); result.current.updateViewport('c.ts', 3) })

    act(() => { result.current.retargetFile('a.ts', 'b.ts', null); result.current.removeFilesUnder('c.ts', null) })
    expect(Object.keys(result.current.files).sort()).toEqual(['a.ts', 'c.ts'])
    rerender({ wt: null })
    expect(Object.keys(result.current.files)).toEqual(['b.ts'])
    expect(result.current.files['b.ts'].draft).toBe('primary')
  })

  it('lands acceptDisk in the captured worktree bucket even after a switch (#3a)', async () => {
    type Pending = { url: string; resolve: (data: unknown) => void }
    const pending: Pending[] = []
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise(res => {
      pending.push({ url: String(url), resolve: (data) => res({ ok: true, status: 200, json: () => Promise.resolve(data) }) })
    })))

    const openTabsRef = { current: [] as string[] }
    const { result, rerender } = renderHook(
      ({ wt }: { wt: string | null }) => useFileState('proj', PROJECT_PATH, wt, NO_DRAFTS, openTabsRef),
      { initialProps: { wt: null as string | null } },
    )

    // A local edit on the primary view, then accept-disk it (captures the primary key).
    act(() => { result.current.updateDraft('a.ts', 'local-edit') })
    expect(result.current.files['a.ts'].draft).toBe('local-edit')
    act(() => { result.current.acceptDisk('a.ts') })
    await waitFor(() => expect(pending.some(p => p.url.includes('/content') && !p.url.includes('worktree='))).toBe(true))
    const acceptFetch = pending.find(p => p.url.includes('/content') && !p.url.includes('worktree='))!

    // Switch to worktree B BEFORE the disk read resolves — the old code aborted it on
    // the epoch controller and/or failed its captured-key guard, dropping the accept.
    rerender({ wt: '/wt/B' })
    await act(async () => { acceptFetch.resolve({ content: 'disk-bytes', revision: 7 }) })

    // Back on primary: the accept landed — draft cleared, disk bytes applied, clean.
    rerender({ wt: null })
    expect(result.current.files['a.ts'].draft).toBeNull()
    expect(result.current.files['a.ts'].serverContent).toBe('disk-bytes')
    expect(result.current.dirtyTabs.has('a.ts')).toBe(false)
  })

  it('clears a conflict immediately from the cached disk version while refresh is pending', async () => {
    type Pending = { url: string; resolve: (data: unknown) => void }
    const pending: Pending[] = []
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise(res => {
      pending.push({ url: String(url), resolve: (data) => res({ ok: true, status: 200, json: () => Promise.resolve(data) }) })
    })))
    const grab = (pred: (u: string) => boolean): Pending => {
      const i = pending.findIndex(p => pred(p.url))
      if (i < 0) throw new Error('no pending fetch matched')
      return pending.splice(i, 1)[0]
    }

    const openTabs = ['a.ts']
    const openTabsRef = { current: openTabs }
    const { result } = renderHook(
      () => useFileState('proj', PROJECT_PATH, null, NO_DRAFTS, openTabsRef),
    )

    await waitFor(() => expect(pending.some(p => p.url.includes('/content'))).toBe(true))
    await act(async () => { grab(u => u.includes('/content')).resolve({ content: 'base', revision: 1 }) })
    act(() => { result.current.updateDraft('a.ts', 'mine') })

    act(() => { sseCallback?.() })
    await waitFor(() => expect(pending.some(p => p.url.includes('/content'))).toBe(true))
    await act(async () => { grab(u => u.includes('/content')).resolve({ content: 'disk', revision: 2 }) })
    expect(result.current.conflictTabs.has('a.ts')).toBe(true)

    act(() => { result.current.acceptDisk('a.ts') })
    expect(result.current.files['a.ts'].draft).toBeNull()
    expect(result.current.files['a.ts'].serverContent).toBe('disk')
    expect(result.current.files['a.ts'].baseRevision).toBe(2)
    expect(result.current.conflictTabs.has('a.ts')).toBe(false)
    expect(result.current.dirtyTabs.has('a.ts')).toBe(false)
    expect(pending.some(p => p.url.includes('/content'))).toBe(true)
  })

  it('does not let acceptDisk refresh discard edits typed after the cached accept', async () => {
    type Pending = { url: string; resolve: (data: unknown) => void }
    const pending: Pending[] = []
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise(res => {
      pending.push({ url: String(url), resolve: (data) => res({ ok: true, status: 200, json: () => Promise.resolve(data) }) })
    })))
    const grab = (pred: (u: string) => boolean): Pending => {
      const i = pending.findIndex(p => pred(p.url))
      if (i < 0) throw new Error('no pending fetch matched')
      return pending.splice(i, 1)[0]
    }

    const openTabs = ['a.ts']
    const openTabsRef = { current: openTabs }
    const { result } = renderHook(
      () => useFileState('proj', PROJECT_PATH, null, NO_DRAFTS, openTabsRef),
    )

    await waitFor(() => expect(pending.some(p => p.url.includes('/content'))).toBe(true))
    await act(async () => { grab(u => u.includes('/content')).resolve({ content: 'base', revision: 1 }) })
    act(() => { result.current.updateDraft('a.ts', 'mine') })
    act(() => { sseCallback?.() })
    await waitFor(() => expect(pending.some(p => p.url.includes('/content'))).toBe(true))
    await act(async () => { grab(u => u.includes('/content')).resolve({ content: 'disk', revision: 2 }) })
    act(() => { result.current.acceptDisk('a.ts') })
    act(() => { result.current.updateDraft('a.ts', 'new edit') })

    await act(async () => { grab(u => u.includes('/content')).resolve({ content: 'disk', revision: 2 }) })

    expect(result.current.files['a.ts'].draft).toBe('new edit')
    expect(result.current.files['a.ts'].serverContent).toBe('disk')
    expect(result.current.files['a.ts'].baseRevision).toBe(2)
    expect(result.current.dirtyTabs.has('a.ts')).toBe(true)
  })

  it('does not let acceptDisk refresh roll back a save completed after cached accept', async () => {
    type Pending = { url: string; init?: RequestInit; resolve: (data: unknown) => void }
    const pending: Pending[] = []
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => new Promise(res => {
      pending.push({ url: String(url), init, resolve: (data) => res({ ok: true, status: 200, json: () => Promise.resolve(data) }) })
    })))
    const grab = (pred: (p: Pending) => boolean): Pending => {
      const i = pending.findIndex(pred)
      if (i < 0) throw new Error('no pending fetch matched')
      return pending.splice(i, 1)[0]
    }

    const openTabs = ['a.ts']
    const openTabsRef = { current: openTabs }
    const { result } = renderHook(
      () => useFileState('proj', PROJECT_PATH, null, NO_DRAFTS, openTabsRef),
    )

    await waitFor(() => expect(pending.some(p => p.url.includes('/content'))).toBe(true))
    await act(async () => { grab(p => p.url.includes('/content')).resolve({ content: 'base', revision: 1 }) })
    act(() => { result.current.updateDraft('a.ts', 'mine') })
    act(() => { sseCallback?.() })
    await waitFor(() => expect(pending.some(p => p.url.includes('/content'))).toBe(true))
    await act(async () => { grab(p => p.url.includes('/content')).resolve({ content: 'disk', revision: 2 }) })
    act(() => { result.current.acceptDisk('a.ts') })
    act(() => { result.current.updateDraft('a.ts', 'saved-after-accept') })

    await act(async () => {
      const savePromise = result.current.save('a.ts', 'saved-after-accept')
      await waitFor(() => expect(pending.some(p => p.init?.method === 'PUT')).toBe(true))
      grab(p => p.init?.method === 'PUT').resolve({ revision: 3 })
      await savePromise
    })
    expect(result.current.files['a.ts'].serverContent).toBe('saved-after-accept')
    expect(result.current.files['a.ts'].baseRevision).toBe(3)

    await act(async () => { grab(p => p.url.includes('/content') && !p.init?.method).resolve({ content: 'disk', revision: 2 }) })

    expect(result.current.files['a.ts'].serverContent).toBe('saved-after-accept')
    expect(result.current.files['a.ts'].baseRevision).toBe(3)
    expect(result.current.files['a.ts'].draft).toBeNull()
    expect(result.current.dirtyTabs.has('a.ts')).toBe(false)
  })

  it('waits for disk content after a save-time 409 before accepting disk', async () => {
    type Pending = { url: string; init?: RequestInit; resolve: (res: Response) => void }
    const pending: Pending[] = []
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => new Promise<Response>(res => {
      pending.push({ url: String(url), init, resolve: res })
    })))
    const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const grab = (pred: (p: Pending) => boolean): Pending => {
      const i = pending.findIndex(pred)
      if (i < 0) throw new Error('no pending fetch matched')
      return pending.splice(i, 1)[0]
    }

    const openTabs = ['a.ts']
    const openTabsRef = { current: openTabs }
    const { result } = renderHook(
      () => useFileState('proj', PROJECT_PATH, null, NO_DRAFTS, openTabsRef),
    )

    await waitFor(() => expect(pending.some(p => p.url.includes('/content'))).toBe(true))
    await act(async () => { grab(p => p.url.includes('/content')).resolve(ok({ content: 'base', revision: 1 })) })
    act(() => { result.current.updateDraft('a.ts', 'mine') })

    await act(async () => {
      const savePromise = result.current.save('a.ts', 'mine')
      await waitFor(() => expect(pending.some(p => p.init?.method === 'PUT')).toBe(true))
      grab(p => p.init?.method === 'PUT').resolve(new Response(JSON.stringify({ error: 'revision conflict', currentRevision: 2 }), { status: 409, headers: { 'Content-Type': 'application/json' } }))
      await savePromise
    })
    expect(result.current.files['a.ts'].status).toBe('conflict')
    expect(result.current.files['a.ts'].serverContent).toBe('base')
    expect(result.current.files['a.ts'].serverRevision).toBe(1)

    act(() => { result.current.acceptDisk('a.ts') })
    expect(result.current.files['a.ts'].status).toBe('conflict')
    expect(result.current.files['a.ts'].draft).toBe('mine')

    await act(async () => { grab(p => p.url.includes('/content') && !p.init?.method).resolve(ok({ content: 'disk-after-409', revision: 2 })) })

    expect(result.current.files['a.ts'].status).toBe('clean')
    expect(result.current.files['a.ts'].draft).toBeNull()
    expect(result.current.files['a.ts'].serverContent).toBe('disk-after-409')
    expect(result.current.files['a.ts'].baseRevision).toBe(2)
  })

  it('marks a cached accept missing when the follow-up disk read returns 404', async () => {
    type Pending = { url: string; resolve: (res: Response) => void }
    const pending: Pending[] = []
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise<Response>(res => {
      pending.push({ url: String(url), resolve: res })
    })))
    const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const grab = (pred: (u: string) => boolean): Pending => {
      const i = pending.findIndex(p => pred(p.url))
      if (i < 0) throw new Error('no pending fetch matched')
      return pending.splice(i, 1)[0]
    }

    const openTabs = ['a.ts']
    const openTabsRef = { current: openTabs }
    const { result } = renderHook(
      () => useFileState('proj', PROJECT_PATH, null, NO_DRAFTS, openTabsRef),
    )

    await waitFor(() => expect(pending.some(p => p.url.includes('/content'))).toBe(true))
    await act(async () => { grab(u => u.includes('/content')).resolve(ok({ content: 'base', revision: 1 })) })
    act(() => { result.current.updateDraft('a.ts', 'mine') })
    act(() => { sseCallback?.() })
    await waitFor(() => expect(pending.some(p => p.url.includes('/content'))).toBe(true))
    await act(async () => { grab(u => u.includes('/content')).resolve(ok({ content: 'disk', revision: 2 })) })

    act(() => { result.current.acceptDisk('a.ts') })
    await act(async () => { grab(u => u.includes('/content')).resolve(new Response(null, { status: 404 })) })

    expect(result.current.files['a.ts'].status).toBe('missing')
    expect(result.current.files['a.ts'].draft).toBeNull()
  })
})

it.each([404, 500])('an edit after a cached accept stays as it is when the read of the disk gives %i', async (status) => {
  const answer = (code: number, body: unknown = {}) => new Response(JSON.stringify(body), { status: code })
  let respond: (res: Response) => void = () => {}
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(res => { respond = res })))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { result } = mount(['a.ts'])
  await act(async () => { respond(answer(200, { content: 'base', revision: 1 })) })
  act(() => { result.current.updateDraft('a.ts', 'mine') })
  act(() => { sseCallback?.() })
  await act(async () => { respond(answer(200, { content: 'disk', revision: 2 })) })
  act(() => { result.current.acceptDisk('a.ts') })
  act(() => { result.current.updateDraft('a.ts', 'new edit') })
  const before = result.current.files['a.ts']
  await act(async () => { respond(answer(status)) })
  expect(result.current.files['a.ts']).toEqual(before)
  expect(before).toMatchObject({ draft: 'new edit', status: 'dirty', serverContent: 'disk' })
})

describe('a change of many buffers', () => {
  it('renames what is in the folder, and nothing beside it', () => {
    const { result } = mount([])
    for (const path of ['dir', 'dir/a.ts', 'dir/sub/b.ts', 'dir2/c.ts', 'o.ts']) act(() => { result.current.updateDraft(path, `text of ${path}`) })
    const drafts = () => Object.fromEntries(Object.entries(result.current.files).map(([path, { draft }]) => [path, draft]))
    act(() => { result.current.retargetFile('dir', 'new', null) })
    expect(drafts()).toEqual({
      new: 'text of dir', 'new/a.ts': 'text of dir/a.ts', 'new/sub/b.ts': 'text of dir/sub/b.ts', 'dir2/c.ts': 'text of dir2/c.ts', 'o.ts': 'text of o.ts',
    })
  })

  it('deletes what is in the folder, but no unsaved text and nothing beside it', () => {
    const { result } = mount([])
    act(() => { for (const path of ['dir', 'dir/a.ts', 'dir/sub/b.ts', 'dir2/c.ts']) result.current.updateViewport(path, 2) })
    act(() => { result.current.updateDraft('dir/mine.ts', 'typed') })
    act(() => { result.current.removeFilesUnder('dir', null) })
    expect(Object.keys(result.current.files).sort()).toEqual(['dir/mine.ts', 'dir2/c.ts'])
  })

  it('keeps each kind of unsaved work without a tab', async () => {
    const { result } = mount(['draft.ts'])
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const answers: Record<string, Promise<Response>> = {
      'saving.ts': new Promise(() => {}),
      'dirty.ts': Promise.resolve(new Response('{"error":"no"}', { status: 500 })),
      'conflict.ts': Promise.resolve(new Response('{}', { status: 409 })),
      'draft.ts': Promise.resolve(new Response('{}', { status: 404 })),
    }
    vi.stubGlobal('fetch', vi.fn((url: string) => answers[new URL(url, 'http://x').searchParams.get('path')!]))
    act(() => { for (const path of [...Object.keys(answers), 'clean.ts']) result.current.updateViewport(path, 2) })
    await act(async () => { for (const path of ['saving.ts', 'dirty.ts', 'conflict.ts']) void result.current.save(path, 'x') })
    act(() => { result.current.updateDraft('draft.ts', 'typed') })
    await act(async () => { sseCallback?.() })
    const statuses = () => Object.fromEntries(Object.entries(result.current.files).map(([path, { status, draft }]) => [path, `${status} ${draft}`]))
    act(() => { result.current.gcBuffers(new Set()) })
    expect(statuses()).toEqual({ 'draft.ts': 'missing typed', 'saving.ts': 'saving null', 'dirty.ts': 'dirty null', 'conflict.ts': 'conflict null' })
  })
})

describe('useFileState refused save', () => {
  it.each(['save', 'forceSave'] as const)('%s keeps the draft and gives the reason of the server', async (action) => {
    const { result } = mount([])
    act(() => { result.current.updateDraft('a.txt', 'edit') })
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(Response.json({ error: 'the file is not UTF-8 text' }, { status: 415 }))))
    await act(async () => { await result.current[action]('a.txt', 'edit') })
    expect(toastError).toHaveBeenLastCalledWith('Failed to save a.txt: the file is not UTF-8 text', { id: 'save:a.txt' })
    expect(result.current.files['a.txt'].draft).toBe('edit')
  })
})

describe('useFileState saves of one file', () => {
  it('sends the next save only after the answer of the one before, with its revision', async () => {
    const { result } = mount([])
    const sent: { body: { content: string; baseRevision?: number }; answer: (revision: number) => void }[] = []
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise<Response>(resolve => {
      sent.push({ body: JSON.parse(String(init.body)), answer: revision => resolve(Response.json({ revision })) })
    })))
    const saves: Promise<unknown>[] = []
    for (const content of ['one', 'two', 'three']) {
      act(() => { result.current.updateDraft('a.txt', content) })
      act(() => { saves.push(result.current.save('a.txt', content)) })
    }
    for (const revision of [1, 2, 3]) {
      expect(sent).toHaveLength(revision)
      await act(async () => { sent[revision - 1].answer(revision) })
    }
    await act(async () => { await Promise.all(saves) })
    expect(sent.map(s => s.body)).toEqual([{ content: 'one' }, { content: 'two', baseRevision: 1 }, { content: 'three', baseRevision: 2 }])
    expect(result.current.files['a.txt']).toMatchObject({ status: 'clean', serverContent: 'three', baseRevision: 3 })
  })

  it('a waiting save keeps the revision of its key press when the one before fails', async () => {
    const answers: ((res: Response) => void)[] = []
    const sent: { baseRevision?: number }[] = []
    let disk = { content: 'base', revision: 1 }
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return Promise.resolve(Response.json(disk))
      sent.push(JSON.parse(String(init.body)))
      return new Promise<Response>(resolve => { answers.push(resolve) })
    }))
    const { result } = mount(['a.ts'])
    await waitFor(() => expect(result.current.files['a.ts']?.baseRevision).toBe(1))
    const saves: Promise<unknown>[] = []
    for (let i = 0; i < 2; i++) act(() => { saves.push(result.current.save('a.ts', 'base')) })
    disk = { content: 'agent', revision: 2 }
    act(() => { sseCallback?.() })
    await waitFor(() => expect(result.current.files['a.ts'].baseRevision).toBe(2))
    await act(async () => { answers[0](new Response(null, { status: 409 })) })
    await act(async () => { answers[1](new Response(null, { status: 409 })); await Promise.all(saves) })
    expect(sent.map(s => s.baseRevision)).toEqual([1, 1])
  })

  it.each(['save', 'forceSave'] as const)('a failed %s passes on the revision of the save before it', async (second) => {
    const { result } = mount([])
    const sent: { baseRevision?: number }[] = []
    const answers = [Response.json({ revision: 1 }), new Response(null, { status: 500 }), Response.json({ revision: 2 })]
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)))
      return answers[sent.length - 1]
    }))
    act(() => { result.current.updateDraft('a.txt', 'text') })
    await act(async () => {
      await Promise.all([result.current.save('a.txt', 'one'), result.current[second]('a.txt', 'two'), result.current.save('a.txt', 'three')])
    })
    expect(sent.map(s => s.baseRevision)).toEqual([undefined, second === 'save' ? 1 : undefined, 1])
  })
})

describe('refetch of open files', () => {
  const setup = async () => {
    const pending: Array<(content: string, revision: number) => void> = []
    vi.stubGlobal('fetch', vi.fn(() => new Promise(res => {
      pending.push((content, revision) => res({ ok: true, status: 200, json: () => Promise.resolve({ content, revision }) }))
    })))
    const { result } = mount(['a.ts'])
    await act(async () => { pending.shift()!('zero', 1) })
    return { result, pending, content: () => result.current.files['a.ts'].serverContent }
  }

  it('signals during a slow read do not stop its answer, and share one more read', async () => {
    const { pending, content } = await setup()
    act(() => { for (let i = 0; i < 5; i++) sseCallback!() })
    expect(pending).toHaveLength(1)
    await act(async () => { pending.shift()!('one', 2) })
    expect(content()).toBe('one')
    expect(pending).toHaveLength(1)
    await act(async () => { pending.shift()!('two', 3) })
    expect(content()).toBe('two')
    expect(pending).toHaveLength(0)
  })

  it('an answer from before a save makes no conflict with the draft after it', async () => {
    const { result, pending, content } = await setup()
    act(() => { sseCallback!() })
    const read = pending.shift()!
    act(() => { result.current.updateDraft('a.ts', 'mine') })
    act(() => { void result.current.save('a.ts', 'mine') })
    await waitFor(() => expect(pending).toHaveLength(1))
    await act(async () => { pending.shift()!('', 5) })
    act(() => { result.current.updateDraft('a.ts', 'mine and more') })
    await act(async () => { read('zero', 1) })
    expect(result.current.files['a.ts'].status).toBe('dirty')
    expect(content()).toBe('mine')
  })

  it.each(['first read', 'read of an opened tab'])('a late 404 of the %s does not hide the content of a later read', async (kind) => {
    const pending: Array<(status: number, body?: unknown) => void> = []
    vi.stubGlobal('fetch', vi.fn(() => new Promise(res => {
      pending.push((status, body) => res({ ok: status === 200, status, json: () => Promise.resolve(body) }))
    })))
    const { result } = mount(['a.ts'])
    if (kind === 'read of an opened tab') {
      await act(async () => { pending.shift()!(200, { content: 'zero', revision: 1 }) })
      act(() => { result.current.fetchForTab('a.ts') })
    }
    act(() => { sseCallback!() })
    const early = pending.shift()!
    const later = pending.shift()
    await act(async () => { later?.(200, { content: 'good', revision: 2 }) })
    await act(async () => { early(404) })
    await act(async () => { pending.shift()?.(200, { content: 'good', revision: 2 }) })
    expect(result.current.files['a.ts']).toMatchObject({ serverContent: 'good', status: 'clean' })
  })

  it('a worktree switch cancels the reads of the worktree before', () => {
    const signals: AbortSignal[] = []
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => { signals.push(init.signal!); return new Promise(() => {}) }))
    const { rerender } = mount(['a.ts'])
    rerender({ wt: '/wt/B' })
    expect(signals.map(s => s.aborted)).toEqual([true, false])
  })

  it('a read that ended leaves no listener behind', async () => {
    const add = vi.spyOn(AbortSignal.prototype, 'addEventListener')
    const { pending } = await setup()
    act(() => { sseCallback!() })
    await act(async () => { pending.shift()!('one', 2) })
    const ends = add.mock.calls.map(([, , options]) => (options as AddEventListenerOptions | undefined)?.signal).filter(s => s != null)
    expect(ends.length).toBeGreaterThan(0)
    expect(ends.every(signal => signal.aborted)).toBe(true)
    add.mockRestore()
  })

  it('reads nothing in a hidden document', async () => {
    const { pending } = await setup()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    act(() => { sseCallback!() })
    expect(pending).toHaveLength(0)
    hidden.mockRestore()
  })

  it('a read that hangs does not hold the other files', async () => {
    const pending: Array<{ url: string; answer: (content: string, revision: number) => Promise<void> }> = []
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise(res => {
      pending.push({ url, answer: (content, revision) => act(async () => { res({ ok: true, status: 200, json: () => Promise.resolve({ content, revision }) }) }) })
    })))
    const answer = (path: string, content: string, revision: number) =>
      pending.splice(pending.findIndex(p => p.url.includes(path)), 1)[0].answer(content, revision)
    const { result } = mount(['slow.ts', 'a.ts'])
    await answer('slow.ts', 'v1', 1)
    await answer('a.ts', 'v1', 1)
    act(() => { sseCallback!() })
    await answer('a.ts', 'v2', 2)
    act(() => { sseCallback!() })
    await answer('a.ts', 'v3', 3)
    expect(result.current.files['a.ts'].serverContent).toBe('v3')
    expect(pending.map(p => p.url)).toEqual([expect.stringContaining('slow.ts')])
  })

  it('reads the open files each minute without a signal', async () => {
    vi.useFakeTimers()
    try {
      const { pending } = await setup()
      act(() => { vi.advanceTimersByTime(60_000) })
      expect(pending).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })
})
