// @vitest-environment jsdom
//
// A save names the revision that the edit started from, so the server can refuse
// to overwrite a file that changed on disk since then.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'

vi.mock('../useSSE', () => ({ useSSERefresh: () => {}, addSSEListener: () => () => {} }))

import { useFileState } from '../useFileState'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('useFileState save', () => {
  it('sends the base revision with each save after an edit', async () => {
    const saves: unknown[] = []
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') saves.push(JSON.parse(String(init.body)))
      const body = init?.method === 'PUT' ? { revision: 10 + saves.length } : { content: 'disk', revision: 10 }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })
    }))
    const openTabs = { current: ['a.ts'] }
    const { result } = renderHook(() => useFileState('proj', '/repo/proj', null, {}, openTabs.current, openTabs))
    await waitFor(() => expect(result.current.files['a.ts']?.serverRevision).toBe(10))

    act(() => { result.current.updateDraft('a.ts', 'one') })
    await act(async () => { await result.current.save('a.ts', 'one') })
    act(() => { result.current.updateDraft('a.ts', 'two') })
    await act(async () => { await result.current.save('a.ts', 'two') })

    expect(saves).toEqual([
      { content: 'one', baseRevision: 10 },
      { content: 'two', baseRevision: 11 },
    ])
  })

  it('continues from the revision of a save that is still in flight', async () => {
    const bodies: unknown[] = []
    const answers: (() => void)[] = []
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      const ok = (body: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(body) })
      if (init?.method !== 'PUT') return Promise.resolve(ok({ content: 'disk', revision: 10 }))
      bodies.push(JSON.parse(String(init.body)))
      const revision = 10 + bodies.length
      return new Promise(resolve => { answers.push(() => resolve(ok({ revision }))) })
    }))
    const openTabs = { current: ['a.ts'] }
    const { result } = renderHook(() => useFileState('proj', '/repo/proj', null, {}, openTabs.current, openTabs))
    await waitFor(() => expect(result.current.files['a.ts']?.serverRevision).toBe(10))

    act(() => { result.current.updateDraft('a.ts', 'one') })
    let saves: Promise<unknown>[] = []
    act(() => { saves = [result.current.save('a.ts', 'one'), result.current.save('a.ts', 'one')] })
    await waitFor(() => expect(answers).toHaveLength(1))
    answers[0]()
    await waitFor(() => expect(answers).toHaveLength(2))
    await act(async () => { answers[1](); await Promise.all(saves) })

    expect(bodies).toEqual([
      { content: 'one', baseRevision: 10 },
      { content: 'one', baseRevision: 11 },
    ])
    expect(result.current.files['a.ts'].status).toBe('clean')
  })
})
