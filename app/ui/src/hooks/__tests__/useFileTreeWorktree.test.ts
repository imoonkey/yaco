// @vitest-environment jsdom
//
// useFileTree per-worktree race guard (design §P3 race guards, r2 §C). A directory
// expand issued for worktree A that resolves AFTER a switch to worktree B must be
// dropped — worktree A's children never merge into worktree B's tree. The captured-
// worktree check is what catches a child fetch that resolved just before the epoch
// abort fired (the resolved-then-switched race the AbortController alone can't).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act, cleanup, waitFor } from '@testing-library/react'
import type { FileNode } from '../../types'

// useFileTree wires useSSERefresh (opens a WebSocket). Stub it.
const sse = vi.hoisted(() => ({ refresh: (_callback: () => void) => {} }))
vi.mock('../useSSE', () => ({
  readFailed: () => {},
  useSSERefresh: (_channel: string, callback: () => void) => { sse.refresh(callback) },
  addSSEListener: () => () => {},
}))

import { useFileTree } from '../useApi'

type Pending = { url: string; resolve: (data: unknown) => void; fail: () => void }
let pending: Pending[]

beforeEach(() => {
  pending = []
  vi.stubGlobal('fetch', vi.fn((url: string) => new Promise(res => {
    pending.push({
      url: String(url),
      resolve: (data) => res({ ok: true, status: 200, json: () => Promise.resolve(data) }),
      // A non-ok response makes fetchJson throw a (non-Abort) ApiError → catch path.
      fail: () => res({ ok: false, status: 500, json: () => Promise.resolve({}) }),
    })
  })))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const dir = (path: string, children: FileNode[] = []): FileNode => ({ name: path.split('/').pop()!, path, type: 'dir', children })
const file = (path: string): FileNode => ({ name: path.split('/').pop()!, path, type: 'file' })

const isRoot = (p: Pending) => !p.url.includes('/children') && !p.url.includes('/content')
const isChild = (p: Pending) => p.url.includes('/children')
const hasWt = (p: Pending) => p.url.includes('worktree=')
const take = (pred: (p: Pending) => boolean): Pending => {
  const i = pending.findIndex(pred)
  if (i < 0) throw new Error('no pending fetch matched')
  return pending.splice(i, 1)[0]
}

describe('useFileTree worktree race guard', () => {
  it('drops a stale loadRoot result after a worktree switch (captured-key check)', async () => {
    const { result, rerender } = renderHook(
      ({ wt }: { wt: string | null }) => useFileTree('proj', wt),
      { initialProps: { wt: null as string | null } },
    )

    // Primary root load is issued but held open.
    await waitFor(() => expect(pending.some(p => isRoot(p) && !hasWt(p))).toBe(true))
    const staleRoot = take(p => isRoot(p) && !hasWt(p))

    // Switch to worktree B; B's root resolves and is shown.
    rerender({ wt: '/wt/B' })
    await waitFor(() => expect(pending.some(p => isRoot(p) && hasWt(p))).toBe(true))
    await act(async () => { take(p => isRoot(p) && hasWt(p)).resolve([dir('b-only')]) })
    expect(result.current.data).toEqual([dir('b-only')])

    // The stale primary root resolves LAST. The mock ignores the abort signal, so the
    // only thing that can drop it is loadRoot's captured-worktree check — without it,
    // worktree A's root would clobber B's tree.
    await act(async () => { staleRoot.resolve([dir('primary-only')]) })
    expect(result.current.data).toEqual([dir('b-only')])
  })

  it('drops a stale expandDir child-fetch after a worktree switch', async () => {
    const { result, rerender } = renderHook(
      ({ wt }: { wt: string | null }) => useFileTree('proj', wt),
      { initialProps: { wt: null as string | null } },
    )

    // Primary root load resolves with a single 'src' dir (no children yet).
    await waitFor(() => expect(pending.some(p => isRoot(p) && !hasWt(p))).toBe(true))
    await act(async () => { take(p => isRoot(p) && !hasWt(p)).resolve([dir('src')]) })
    expect(result.current.data).toEqual([dir('src')])

    // Expand 'src' on the primary view → a child fetch we hold open.
    act(() => { void result.current.expandDir('src') })
    await waitFor(() => expect(pending.some(p => isChild(p) && !hasWt(p))).toBe(true))
    const staleChild = take(p => isChild(p) && !hasWt(p))

    // Switch to worktree B; its root resolves (src present, still no children).
    rerender({ wt: '/wt/B' })
    await waitFor(() => expect(pending.some(p => isRoot(p) && hasWt(p))).toBe(true))
    await act(async () => { take(p => isRoot(p) && hasWt(p)).resolve([dir('src')]) })

    // The stale primary child fetch resolves LAST — must be dropped (not merged).
    await act(async () => { staleChild.resolve([file('src/leaked.ts')]) })
    const srcAfterStale = result.current.data!.find(n => n.path === 'src')!
    expect(srcAfterStale.children).toEqual([])

    // A fresh expand on B merges correctly — the guard drops only stale results.
    act(() => { void result.current.expandDir('src') })
    await waitFor(() => expect(pending.some(p => isChild(p) && hasWt(p))).toBe(true))
    await act(async () => { take(p => isChild(p) && hasWt(p)).resolve([file('src/real.ts')]) })
    const srcOnB = result.current.data!.find(n => n.path === 'src')!
    expect(srcOnB.children).toEqual([file('src/real.ts')])
  })

  it('an expandDir from before a switch does not mark the folder of the new tree as loaded', async () => {
    const { result, rerender } = renderHook(({ wt }: { wt: string | null }) => useFileTree('proj', wt), { initialProps: { wt: null as string | null } })
    const { expandDir: old } = result.current
    rerender({ wt: '/wt/B' })
    await waitFor(() => expect(pending.some(p => isRoot(p) && hasWt(p))).toBe(true))
    await act(async () => { take(p => isRoot(p) && hasWt(p)).resolve([dir('src')]) })
    act(() => { void old('src') })
    expect(pending.some(isChild)).toBe(false)
    act(() => { void result.current.expandDir('src') })
    await act(async () => { take(isChild).resolve([file('src/b.ts')]) })
    expect(result.current.data![0].children!.map(n => n.path)).toEqual(['src/b.ts'])
  })

  it('clears the previous worktree tree synchronously on switch (no stale rows arm a destructive op against the new worktree)', async () => {
    const { result, rerender } = renderHook(
      ({ wt }: { wt: string | null }) => useFileTree('proj', wt),
      { initialProps: { wt: null as string | null } },
    )

    // Primary root resolves with a tree.
    await waitFor(() => expect(pending.some(p => isRoot(p) && !hasWt(p))).toBe(true))
    await act(async () => { take(p => isRoot(p) && !hasWt(p)).resolve([dir('primary-only')]) })
    expect(result.current.data).toEqual([dir('primary-only')])

    // Switch to B: the previous tree must be dropped IMMEDIATELY — before B's root
    // resolves — so the explorer never renders primary's rows under worktree B (no
    // remount now reloads it). Without the sync clear, data would still be primary's.
    rerender({ wt: '/wt/first-time' })
    expect(result.current.data).toBeNull()

    // B's root resolves → B's tree shows.
    await waitFor(() => expect(pending.some(p => isRoot(p) && hasWt(p))).toBe(true))
    await act(async () => { take(p => isRoot(p) && hasWt(p)).resolve([dir('b-only')]) })
    expect(result.current.data).toEqual([dir('b-only')])
  })

  it('does not surface a stale loadRoot FAILURE on the new worktree', async () => {
    const { result, rerender } = renderHook(
      ({ wt }: { wt: string | null }) => useFileTree('proj', wt),
      { initialProps: { wt: null as string | null } },
    )

    // Primary root load is issued but held open.
    await waitFor(() => expect(pending.some(p => isRoot(p) && !hasWt(p))).toBe(true))
    const staleRoot = take(p => isRoot(p) && !hasWt(p))

    // Switch to B; B's root resolves cleanly (error stays null).
    rerender({ wt: '/wt/B' })
    await waitFor(() => expect(pending.some(p => isRoot(p) && hasWt(p))).toBe(true))
    await act(async () => { take(p => isRoot(p) && hasWt(p)).resolve([dir('b-only')]) })
    expect(result.current.error).toBeNull()

    // The stale primary root FAILS last — its error must not surface on B's view.
    await act(async () => { staleRoot.fail() })
    expect(result.current.error).toBeNull()
    expect(result.current.data).toEqual([dir('b-only')])
  })

  it('a folder that loads during a refresh keeps its rows', async () => {
    const { result } = renderHook(() => useFileTree('proj', null))
    const root = [dir('a'), dir('b')]
    await act(async () => { take(isRoot).resolve(root) })
    act(() => { void result.current.expandDir('a') })
    await act(async () => { take(isChild).resolve([dir('a/sub')]) })

    act(() => { void result.current.refresh() })
    await act(async () => { take(isRoot).resolve(root) })
    const folderA = take(isChild)
    act(() => { void result.current.expandDir('b') })
    await act(async () => { take(isChild).resolve([file('b/new.ts')]) })
    act(() => { void result.current.expandDir('a/sub') })
    await act(async () => { take(isChild).resolve([file('a/sub/deep.ts')]) })
    await act(async () => { folderA.resolve([dir('a/sub'), file('a/two.ts')]) })

    expect(result.current.data).toEqual([
      dir('a', [dir('a/sub', [file('a/sub/deep.ts')]), file('a/two.ts')]),
      dir('b', [file('b/new.ts')]),
    ])
  })

  it('draws the last rows of a worktree at once, and a folder that opens in them stays open', async () => {
    const { result, rerender } = renderHook(({ wt }: { wt: string }) => useFileTree('kept', wt), { initialProps: { wt: '/a' } })
    await act(async () => { take(isRoot).resolve([dir('src'), file('old.ts')]) })
    rerender({ wt: '/b' })
    await act(async () => { take(isRoot).resolve([dir('b-only')]) })

    rerender({ wt: '/a' })
    expect(result.current.data).toEqual([dir('src'), file('old.ts')])
    act(() => { void result.current.expandDir('src') })
    await act(async () => { take(isChild).resolve([file('src/x.ts')]) })
    await act(async () => { take(isRoot).resolve([dir('src'), file('new.ts')]) })
    await act(async () => { take(isChild).resolve([file('src/x.ts')]) })
    expect(result.current.data).toEqual([dir('src', [file('src/x.ts')]), file('new.ts')])
  })

  it('a file that was deleted before a switch does not come back with the last rows', async () => {
    const { result, rerender } = renderHook(({ wt }: { wt: string }) => useFileTree('deleted', wt), { initialProps: { wt: '/a' } })
    await act(async () => { take(isRoot).resolve([file('x.ts'), file('y.ts')]) })
    act(() => { result.current.patchTree(tree => tree!.filter(n => n.path !== 'x.ts')) })
    rerender({ wt: '/b' })
    rerender({ wt: '/a' })
    expect(result.current.data).toEqual([file('y.ts')])
  })
})

it('an open folder that goes away and comes back has its files again', async () => {
  const signals: (() => void)[] = []
  sse.refresh = callback => { signals.push(callback) }
  const { result } = renderHook(() => useFileTree('proj', null))
  await act(async () => { take(isRoot).resolve([dir('src')]) })
  act(() => { void result.current.expandDir('src') })
  await act(async () => { take(isChild).resolve([file('src/a.ts')]) })
  act(() => { signals.at(-1)!() })
  await act(async () => { take(isRoot).resolve([]) })
  await act(async () => { take(isChild).fail() })
  expect(result.current.data).toEqual([])
  act(() => { signals.at(-1)!() })
  await act(async () => { take(isRoot).resolve([dir('src')]) })
  await act(async () => { take(isChild).resolve([file('src/a.ts')]) })
  expect(result.current.data).toEqual([dir('src', [file('src/a.ts')])])
})

it.each([
  ['after its parent was opened again', ['src/deep', 'src']],
  ['in a closed parent', ['src/deep']],
])('brings the rows of a folder that was open there before, %s', async (project, open) => {
  const { openFolders } = await import('../../lib/openFolders')
  for (const path of open) openFolders(project, null).add(path)
  const { result } = renderHook(() => useFileTree(project, null))
  await act(async () => { take(isRoot).resolve([dir('src'), dir('docs')]) })
  await waitFor(() => expect(pending.filter(isChild)).toHaveLength(2))
  await act(async () => {
    take(p => p.url.endsWith('dir=src')).resolve([dir('src/deep')])
    take(p => p.url.endsWith('dir=src%2Fdeep')).resolve([file('src/deep/a.ts')])
  })
  expect(result.current.data).toEqual([dir('src', [dir('src/deep', [file('src/deep/a.ts')])]), dir('docs')])
})
