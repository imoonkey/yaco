// @vitest-environment jsdom
import { createElement, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'

vi.mock('../useSSE', () => ({ readFailed: () => {}, useSSERefresh: () => {} }))

const toast = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast }))

import { useActiveWorktree } from '../useActiveWorktree'

const LISTS: Record<string, string[]> = { a: ['/a', '/a/wt'], b: ['/b', '/b/wt'], c: ['/c'] }

beforeEach(() => {
  toast.mockClear()
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    const worktrees = LISTS[url.split('/').pop()!].map(id => ({ id }))
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ worktrees }) })
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

/** Every committed state: what a workspace of `project` mounts or renders with. */
function mount(project: string) {
  const commits: string[] = []
  const hook = renderHook(({ project }) => {
    const state = useActiveWorktree(project)
    useLayoutEffect(() => {
      commits.push(`${project}: ${state.activeWorktree} of [${state.worktrees.map(w => w.id)}]`)
    })
    return state
  }, { initialProps: { project } })
  return { ...hook, commits }
}

describe('useActiveWorktree', () => {
  it('never commits a project with the worktree or the list of the previous one', async () => {
    localStorage.setItem('yaco-worktree:a', '/a/wt')
    localStorage.setItem('yaco-worktree:b', '/b/wt')
    const { result, rerender, commits } = mount('a')
    await waitFor(() => expect(result.current.worktrees).toHaveLength(2))
    expect(result.current.activeWorktree).toBe('/a/wt')

    commits.length = 0
    rerender({ project: 'b' })
    await waitFor(() => expect(result.current.worktrees.map(w => w.id)).toEqual(LISTS.b))
    expect([...new Set(commits)]).toEqual(['b: /b/wt of []', 'b: /b/wt of [/b,/b/wt]'])
    expect(localStorage.getItem('yaco-worktree:a')).toBe('/a/wt')
    expect(localStorage.getItem('yaco-worktree:b')).toBe('/b/wt')
  })

  it('does not take a late list of the previous project for its own', async () => {
    localStorage.setItem('yaco-worktree:b', '/b/wt')
    let answerA = () => {}
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise(resolve => {
      if (url.endsWith('/a')) answerA = () => resolve({ ok: true, json: () => Promise.resolve({ worktrees: [{ id: '/a' }] }) })
    })))
    // Without act: the browser runs other tasks between a commit and its effects.
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
    const Probe = ({ project }: { project: string }) => {
      useActiveWorktree(project)
      useLayoutEffect(() => { if (project === 'b') answerA() })
      return null
    }
    const root = createRoot(document.createElement('div'))
    root.render(createElement(Probe, { project: 'a' }))
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    root.render(createElement(Probe, { project: 'b' }))
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    await new Promise(resolve => setTimeout(resolve, 20))
    root.unmount()
    expect(toast).not.toHaveBeenCalled()
    expect(localStorage.getItem('yaco-worktree:b')).toBe('/b/wt')
  })

  it('goes back to the primary checkout when the remembered worktree is gone', async () => {
    localStorage.setItem('yaco-worktree:c', '/c/gone')
    const { result } = mount('c')
    await waitFor(() => expect(result.current.activeWorktree).toBeNull())
    expect(localStorage.getItem('yaco-worktree:c')).toBeNull()
    expect(toast).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('worktree gone is gone'), expect.anything())
  })

  it('remembers a selection', () => {
    const { result } = mount('a')
    act(() => result.current.setActiveWorktree('/a/wt'))
    expect(localStorage.getItem('yaco-worktree:a')).toBe('/a/wt')
  })

  it('keeps a new worktree that the last known list does not have yet', async () => {
    const { result, rerender } = mount('a')
    await waitFor(() => expect(result.current.worktrees).toHaveLength(2))
    rerender({ project: 'b' })
    localStorage.setItem('yaco-worktree:a', '/a/new')
    LISTS.a = ['/a', '/a/new']
    rerender({ project: 'a' })
    expect(result.current.worktrees).toEqual([]) // Else the picker shows the primary as the active one.
    expect(result.current.activeWorktree).toBe('/a/new')
    await waitFor(() => expect(result.current.worktrees.map(w => w.id)).toEqual(LISTS.a))
    expect(result.current.activeWorktree).toBe('/a/new')
  })
})
