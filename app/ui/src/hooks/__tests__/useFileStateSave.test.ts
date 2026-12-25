// @vitest-environment jsdom
//
// A save names the revision that the edit started from, so the server can refuse
// to overwrite a file that changed on disk since then.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'

let refetch: () => void
vi.mock('../useSSE', () => ({ readFailed: () => {}, useSSERefresh: (_channel: string, cb: () => void) => { refetch = cb }, addSSEListener: () => () => {} }))

const offerCopy = vi.hoisted(() => vi.fn())
vi.mock('../../lib/offerCopy', () => ({ offerCopy }))

import { toast } from 'sonner'
import { useFileState } from '../useFileState'

afterEach(() => { cleanup(); offerCopy.mockReset(); vi.unstubAllGlobals() })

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

  it('keeps the draft and tells the user when a save fails', async () => {
    const error = vi.spyOn(toast, 'error').mockReturnValue('id')
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => Promise.resolve(init?.method === 'PUT'
      ? { ok: false, status: 404, json: () => Promise.resolve({ error: 'File not found' }) }
      : { ok: true, status: 200, json: () => Promise.resolve({ content: 'disk', revision: 10 }) })))
    const openTabs = { current: ['src/a.ts'] }
    const { result } = renderHook(() => useFileState('proj', '/repo/proj', null, {}, openTabs.current, openTabs))
    await waitFor(() => expect(result.current.files['src/a.ts']?.serverRevision).toBe(10))

    act(() => { result.current.updateDraft('src/a.ts', 'one') })
    await act(async () => { await result.current.save('src/a.ts', 'one') })

    expect(error.mock.calls).toEqual([['Failed to save src/a.ts: File not found', { id: 'save:src/a.ts' }]])
    expect(result.current.files['src/a.ts']).toMatchObject({ status: 'dirty', draft: 'one' })
  })

  describe('without an answer', () => {
    /** Saves hang until their limit; `disk` is what a read gives. */
    async function openWithHungSaves() {
      const disk = { content: 'disk', revision: 10 }
      const puts: unknown[] = []
      vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
        if (init?.method !== 'PUT') return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ...disk }) })
        puts.push(JSON.parse(String(init.body)))
        return new Promise((_, reject) => { init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))) })
      }))
      const error = vi.spyOn(toast, 'error').mockReset().mockReturnValue('id')
      const openTabs = { current: ['a.ts'] }
      const { result } = renderHook(() => useFileState('proj', '/repo/proj', null, {}, openTabs.current, openTabs))
      await act(() => vi.advanceTimersByTimeAsync(0))
      act(() => { result.current.updateDraft('a.ts', 'mine') })
      act(() => { void result.current.save('a.ts', 'mine') })
      return { disk, puts, error, file: () => result.current.files['a.ts']!, edit: (text: string) => act(() => { result.current.updateDraft('a.ts', text) }), save: () => result.current.save('a.ts', 'mine') }
    }
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })

    it('keeps the draft, tells the user, and sends nothing again', async () => {
      const { puts, error, file } = await openWithHungSaves()
      await act(() => vi.advanceTimersByTimeAsync(45_000))
      expect(file()).toMatchObject({ status: 'dirty', draft: 'mine' })
      expect(error.mock.calls.map(([text]) => text)).toEqual(['Save a.ts: No answer from the server. It is not certain that this was done.'])
      expect(puts).toHaveLength(1)
    })

    it('says nothing when the disk already showed the saved text', async () => {
      const { disk, error, file } = await openWithHungSaves()
      Object.assign(disk, { content: 'mine', revision: 11 })
      await act(async () => { refetch(); await vi.advanceTimersByTimeAsync(0) })
      await act(() => vi.advanceTimersByTimeAsync(45_000))
      expect(file()).toMatchObject({ status: 'clean', draft: null, baseRevision: 11 })
      expect(error).not.toHaveBeenCalled()
    })

    it('says nothing when the user typed on after the disk showed the saved text', async () => {
      const { disk, error, file, edit } = await openWithHungSaves()
      Object.assign(disk, { content: 'mine', revision: 11 })
      await act(async () => { refetch(); await vi.advanceTimersByTimeAsync(0) })
      edit('mine, more')
      await act(() => vi.advanceTimersByTimeAsync(45_000))
      expect(file()).toMatchObject({ status: 'dirty', draft: 'mine, more', baseRevision: 11 })
      expect(error).not.toHaveBeenCalled()
    })

    it('takes its message away when a later read shows the saved text', async () => {
      const dismiss = vi.spyOn(toast, 'dismiss').mockReset()
      const { disk, file } = await openWithHungSaves()
      await act(() => vi.advanceTimersByTimeAsync(45_000))
      Object.assign(disk, { content: 'mine', revision: 11 })
      await act(async () => { refetch(); await vi.advanceTimersByTimeAsync(0) })
      expect(file().status).toBe('clean')
      expect(dismiss).toHaveBeenCalledWith('save:a.ts')
    })

    it('takes its message away when a later save works', async () => {
      const dismiss = vi.spyOn(toast, 'dismiss').mockReset()
      const { save } = await openWithHungSaves()
      await act(() => vi.advanceTimersByTimeAsync(45_000))
      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ revision: 12 }) })))
      await act(() => save())
      expect(dismiss).toHaveBeenCalledWith('save:a.ts')
    })
  })

  it('writes over a known conflict only with a forced save', async () => {
    const bodies: unknown[] = []
    let disk = { content: 'disk', revision: 10 }
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(disk) })
      bodies.push(JSON.parse(String(init.body)))
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ revision: 13 }) })
    }))
    const openTabs = { current: ['a.ts'] }
    const { result } = renderHook(() => useFileState('proj', '/repo/proj', null, {}, openTabs.current, openTabs))
    await waitFor(() => expect(result.current.files['a.ts']?.serverRevision).toBe(10))
    act(() => { result.current.updateDraft('a.ts', 'mine') })
    disk = { content: 'theirs', revision: 12 }
    act(() => refetch())
    await waitFor(() => expect(result.current.files['a.ts'].status).toBe('conflict'))

    await act(async () => { expect(await result.current.save('a.ts', 'mine')).toEqual({ conflict: true }) })
    expect(bodies).toEqual([])
    expect(result.current.files['a.ts']).toMatchObject({ status: 'conflict', draft: 'mine' })

    await act(async () => { await result.current.forceSave('a.ts', 'mine') })
    expect(bodies).toEqual([{ content: 'mine' }])
    expect(result.current.files['a.ts'].status).toBe('clean')
  })

  it.each([
    { name: 'unchanged', revision: 10, status: 'dirty', sent: [{ content: 'mine', baseRevision: 10 }] },
    { name: 'changed', revision: 12, status: 'conflict', sent: [] },
  ])('restores a draft over a file that is $name on disk', async ({ revision, status, sent }) => {
    const bodies: unknown[] = []
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') bodies.push(JSON.parse(String(init.body)))
      const body = init?.method === 'PUT' ? { revision: 13 } : { content: 'disk', revision }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })
    }))
    const drafts = { '/repo/proj': { 'a.ts': { draft: 'mine', baseRevision: 10, viewportLine: 1, updatedAt: 1 } } }
    const openTabs = { current: ['a.ts'] }
    const { result } = renderHook(() => useFileState('proj', '/repo/proj', null, drafts, openTabs.current, openTabs))
    await waitFor(() => expect(result.current.files['a.ts'].serverRevision).toBe(revision))
    expect(result.current.files['a.ts']).toMatchObject({ status, draft: 'mine', baseRevision: 10 })

    await act(async () => { await result.current.save('a.ts', 'mine') })
    expect(bodies).toEqual(sent)
  })

  it('says that a save created a file that was deleted on disk', async () => {
    const message = vi.spyOn(toast, 'success').mockReturnValue('id')
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => Promise.resolve(init?.method === 'PUT'
      ? { ok: true, status: 201, json: () => Promise.resolve({ revision: 11 }) }
      : { ok: true, status: 200, json: () => Promise.resolve({ content: 'disk', revision: 10 }) })))
    const openTabs = { current: ['a.ts'] }
    const { result } = renderHook(() => useFileState('proj', '/repo/proj', null, {}, openTabs.current, openTabs))
    await waitFor(() => expect(result.current.files['a.ts']?.serverRevision).toBe(10))
    act(() => { result.current.updateDraft('a.ts', 'mine') })
    await act(async () => { await result.current.save('a.ts', 'mine') })
    expect(message).toHaveBeenCalledTimes(1)
    expect(result.current.files['a.ts']).toMatchObject({ status: 'clean', serverContent: 'mine', baseRevision: 11 })
  })
})

describe('Undo of Accept Disk', () => {
  type Undo = { duration: number; action: { onClick: () => void } }

  async function acceptTheirs() {
    const message = vi.spyOn(toast, 'message').mockReset().mockReturnValue('id')
    let disk = { content: 'disk', revision: 10 }
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(disk) })))
    const openTabs = { current: ['a.ts'] }
    const view = renderHook(({ wt }: { wt: string | null }) => useFileState('proj', '/repo/proj', wt, {}, openTabs.current, openTabs),
      { initialProps: { wt: null as string | null } })
    const file = () => view.result.current.files['a.ts']
    await waitFor(() => expect(file()?.serverRevision).toBe(10))
    act(() => { view.result.current.updateDraft('a.ts', 'mine') })
    disk = { content: 'theirs', revision: 12 }
    act(() => refetch())
    await waitFor(() => expect(file().status).toBe('conflict'))
    await act(async () => { view.result.current.acceptDisk('a.ts', true) })
    expect(file()).toMatchObject({ status: 'clean', draft: null, serverContent: 'theirs' })
    const options = message.mock.lastCall![1] as unknown as Undo
    expect(options.duration).toBe(8000)
    return { ...view, file, undo: () => act(() => options.action.onClick()) }
  }

  it('gives the draft and the conflict back, also after a worktree switch', async () => {
    const { rerender, undo, file } = await acceptTheirs()
    rerender({ wt: '/wt/b' })
    await undo()
    rerender({ wt: null })
    expect(file()).toMatchObject({ status: 'conflict', draft: 'mine', serverContent: 'theirs', baseRevision: 10 })
  })

  it('does not replace newer edits, saved or not, and offers a copy of the draft', async () => {
    const { result, undo, file } = await acceptTheirs()
    act(() => { result.current.updateDraft('a.ts', 'newer') })
    await undo()
    expect(file()).toMatchObject({ status: 'dirty', draft: 'newer' })
    expect(offerCopy).toHaveBeenLastCalledWith(expect.any(String), 'mine')

    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ revision: 13 }) })))
    await act(async () => { await result.current.save('a.ts', 'newer') })
    await undo()
    expect(file()).toMatchObject({ status: 'clean', draft: null, serverContent: 'newer' })
    expect(offerCopy).toHaveBeenCalledTimes(2)
  })

  it('offers a copy of the draft when the file has another name now', async () => {
    const { result, undo } = await acceptTheirs()
    act(() => { result.current.retargetFile('a.ts', 'b.ts', null) })
    await undo()
    expect(Object.keys(result.current.files)).toEqual(['b.ts'])
    expect(offerCopy).toHaveBeenLastCalledWith(expect.any(String), 'mine')
  })

  it('is not offered when a tab closes without a save', async () => {
    const { result } = await acceptTheirs()
    vi.mocked(toast.message).mockClear()
    act(() => { result.current.updateDraft('a.ts', 'x') })
    await act(async () => { result.current.acceptDisk('a.ts') })
    expect(toast.message).not.toHaveBeenCalled()
  })
})

it('a read that began before a save does not bring back the old text', async () => {
  const reads: ((body: unknown) => void)[] = []
  vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
    const ok = (body: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(body) })
    if (init?.method === 'PUT') return Promise.resolve(ok({ revision: 20 }))
    return new Promise(resolve => { reads.push(body => resolve(ok(body))) })
  }))
  const openTabs = { current: ['a.ts'] }
  const { result } = renderHook(() => useFileState('proj', '/repo/proj', null, {}, openTabs.current, openTabs))
  await act(async () => { reads[0]({ content: 'disk', revision: 10 }) })
  act(() => { refetch() })
  await waitFor(() => expect(reads).toHaveLength(2))
  act(() => { result.current.updateDraft('a.ts', 'mine') })
  await act(async () => { await result.current.save('a.ts', 'mine') })
  await act(async () => { reads[1]({ content: 'disk', revision: 10 }) })
  expect(result.current.files['a.ts']).toMatchObject({ serverContent: 'mine', baseRevision: 20, status: 'clean' })
  await waitFor(() => expect(reads, 'the disk is read again').toHaveLength(3))
})
