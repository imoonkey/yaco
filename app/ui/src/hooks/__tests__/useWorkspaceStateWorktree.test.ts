// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'

vi.mock('../useSSE', () => ({ readFailed: () => {}, useSSERefresh: () => {}, addSSEListener: () => () => {} }))

import { useWorkspaceState } from '../useWorkspaceState'
import { editorTabPaths } from '../../workspace/panelLayoutModel'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear() })

describe('a rename or a delete that the server answers after a worktree switch', () => {
  it('leaves the tabs of the worktree on screen alone', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    const { result, rerender } = renderHook(({ wt }: { wt: string | null }) => useWorkspaceState('p', '/p', wt),
      { initialProps: { wt: null as string | null } })
    const tabs = () => editorTabPaths(result.current.panelLayout.desktop)
    act(() => { result.current.openFileRouted('a.ts') })
    const { retargetPaths, onDeletePath } = result.current
    rerender({ wt: '/wt/b' })
    act(() => {
      expect(retargetPaths('a.ts', 'b.ts', null)).toBe(false)
      expect(onDeletePath('a.ts', null)).toBe(false)
    })
    expect(tabs()).toEqual(['a.ts'])

    act(() => { expect(result.current.retargetPaths('a.ts', 'b.ts', '/wt/b')).toBe(true) })
    expect(tabs()).toEqual(['b.ts'])
    act(() => { expect(result.current.onDeletePath('b.ts', '/wt/b')).toBe(true) })
    expect(tabs()).toEqual([])
  })

  it('keeps the tab and the text of a deleted file that is not saved', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    const { result } = renderHook(() => useWorkspaceState('p', '/p', null))
    act(() => { result.current.openFileRouted('dir/a.ts') })
    act(() => { result.current.updateFileDraft('dir/a.ts', 'typed') })
    act(() => { result.current.openFileRouted('dir/b.ts') })
    act(() => { result.current.onDeletePath('dir', null) })
    expect(editorTabPaths(result.current.panelLayout.desktop)).toEqual(['dir/a.ts'])
    expect(result.current.files['dir/a.ts']?.draft).toBe('typed')
  })
})
