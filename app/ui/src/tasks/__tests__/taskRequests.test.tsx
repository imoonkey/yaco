// @vitest-environment jsdom
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'

beforeEach(() => { vi.stubGlobal('matchMedia', () => ({ matches: false })) })

const signals: Array<() => void> = []
vi.mock('../../hooks/useSSE', () => ({
  readFailed: () => {},
  useSSERefresh: (channel: string, callback: () => void) => { if (channel === 'tasks') signals.push(callback) },
}))
const { useTaskGraph } = await import('../../hooks/useTaskGraph')
const { useTaskData } = await import('../hooks/useTaskData')

const answer = (title: string) => ({ ok: true, json: async () => ({ tasks: { a: { title, parent: null, depends: [], state: 'ready' } } }) })
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1) })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); signals.length = 0 })

const mount = () => renderHook(() => ({ graph: useTaskGraph('p'), detail: useTaskData('p') }))

it('the graph and the detail panel share one request, at mount and for a signal', async () => {
  const fetch = vi.fn(async () => answer('one'))
  vi.stubGlobal('fetch', fetch)
  const { result } = mount()
  await settle()
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(result.current.graph.graph?.tasks.get('a')?.title).toBe('one')
  expect(result.current.detail.tasks.get('a')?.title).toBe('one')

  fetch.mockResolvedValue(answer('two'))
  act(() => { for (const signal of signals.slice(-2)) signal() })
  await settle()
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(result.current.graph.graph?.tasks.get('a')?.title).toBe('two')
  expect(result.current.detail.tasks.get('a')?.title).toBe('two')
})

it('a failed refresh keeps the painted graph; a first load that fails says why', async () => {
  const fetch = vi.fn(async (): Promise<unknown> => answer('one'))
  vi.stubGlobal('fetch', fetch)
  const { result, unmount } = mount()
  await settle()
  const missing = { ok: false, status: 404, json: async () => ({}) }
  fetch.mockResolvedValue(missing)
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(result.current.graph.status).toBe('ready')

  unmount()
  const first = mount()
  await settle()
  expect(first.result.current.graph.status).toBe('missing')
})

it('a graph that opens again has its last tasks at once', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => answer('kept')))
  const { unmount } = mount()
  await settle()
  unmount()
  vi.stubGlobal('fetch', vi.fn(async () => answer('new')))
  const { result } = mount()
  expect(result.current.graph.graph?.tasks.get('a')?.title).toBe('kept')
  expect(result.current.detail.tasks.get('a')?.title).toBe('kept')
  await settle()
  expect(result.current.graph.graph?.tasks.get('a')?.title).toBe('new')
})

it('an edit that fails goes back also when the server has the same tasks as before', async () => {
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => (init?.method ? { ok: false, status: 500, json: async () => ({ error: 'no' }) } : answer('one'))))
  const { result } = mount()
  await settle()
  let edit!: Promise<void>
  act(() => { edit = result.current.detail.updateTask('a', { title: 'edited' }) })
  expect(result.current.detail.tasks.get('a')?.title).toBe('edited')
  await act(async () => { await edit })
  await settle()
  expect(result.current.detail.tasks.get('a')?.title).toBe('one')
})

it('done waits for the checks of the project, and says so', async () => {
  const loading = vi.spyOn(toast, 'loading')
  const dismiss = vi.spyOn(toast, 'dismiss')
  let end!: (value: unknown) => void
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => (init?.method ? new Promise(resolve => { end = resolve }) : answer('one'))))
  const { result } = mount()
  await settle()
  let edit!: Promise<void>
  act(() => {
    edit = result.current.detail.updateTask('a', { state: 'done' })
    void result.current.detail.updateTask('a', { state: 'done' })
  })
  await settle()
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(result.current.detail.tasks.get('a')?.state).toBe('ready')
  expect(loading.mock.calls[0]?.[0]).toContain('"one"')
  await act(async () => { end({ ok: true, json: async () => ({}) }); await edit })
  expect(dismiss).toHaveBeenCalledWith('task-done:p/a')
})

it('one done at a time for each project; another state takes back a done that waits', async () => {
  const loading = vi.spyOn(toast, 'loading')
  const sent: string[] = []
  const ends: Array<(value: unknown) => void> = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (!init?.method) return answer('one')
    const { state } = JSON.parse(init.body as string) as { state: string }
    sent.push(`${url.split('/tasks/')[1]} ${state}`)
    return state === 'done' ? new Promise(resolve => ends.push(resolve)) : { ok: true, json: async () => ({}) }
  }))
  const { result } = renderHook(() => ({ q: useTaskData('q'), other: useTaskData('other') }))
  await settle()
  act(() => {
    for (const id of ['a', 'b', 'c']) void result.current.q.updateTask(id, { state: 'done' })
    void result.current.other.updateTask('a', { state: 'done' })
  })
  await settle()
  expect(sent).toEqual(['q/a done', 'other/a done'])
  expect(loading.mock.calls.filter(([text]) => String(text).includes('Keep this page open'))).toHaveLength(2)

  act(() => { void result.current.q.updateTask('b', { state: 'running' }) })
  await settle()
  ends[0]!({ ok: false, status: 409, json: async () => ({ error: 'gate is red' }) })
  await settle()
  expect(sent).toEqual(['q/a done', 'other/a done', 'q/b running', 'q/c done'])
  for (const end of ends) end({ ok: true, json: async () => ({}) })
  await settle()
})
