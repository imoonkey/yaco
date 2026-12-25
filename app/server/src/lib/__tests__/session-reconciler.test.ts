import { afterEach, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({ sessions: vi.fn(), emitRefresh: vi.fn() }))
vi.mock('../projects', () => ({ loadProjects: async () => [] }))
vi.mock('../agent', () => ({ fetchAllSessionsFromCli: mock.sessions }))
vi.mock('../notify', () => ({ emitRefresh: mock.emitRefresh }))

import { endReconcilerRest, startSessionReconciler, stopSessionReconciler } from '../session-reconciler'

afterEach(() => {
  stopSessionReconciler()
  vi.useRealTimers()
})

it.each([
  ['starts', { status: 'starting' }, 2],
  ['stands at a startup screen', { status: 'blocked' }, 2],
  ['has a question', { status: 'blocked', blockReason: 'question' }, 1],
])('a session that %s: calls in 8 s', async (_, session, calls) => {
  vi.useFakeTimers()
  mock.sessions.mockClear().mockResolvedValue([{ name: 'a', ...session }])
  startSessionReconciler()
  await vi.advanceTimersByTimeAsync(8_000)
  expect(mock.sessions).toHaveBeenCalledTimes(calls)
})

it('asks 8 s after a change of a session, also when more changes follow', async () => {
  vi.useFakeTimers()
  mock.sessions.mockClear().mockResolvedValue([{ name: 'a', status: 'idle' }])
  startSessionReconciler()
  await vi.advanceTimersByTimeAsync(20_000)
  for (let i = 0; i < 8; i++) {
    endReconcilerRest()
    await vi.advanceTimersByTimeAsync(1_000)
  }
  expect(mock.sessions).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(59_000)
  expect(mock.sessions).toHaveBeenCalledTimes(2)
  stopSessionReconciler()
  endReconcilerRest()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(mock.sessions).toHaveBeenCalledTimes(2)
})

it('does not lose a change that comes while it asks', async () => {
  vi.useFakeTimers()
  mock.sessions.mockClear().mockImplementationOnce(async () => { endReconcilerRest(); return [] }).mockResolvedValue([])
  startSessionReconciler()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(mock.sessions).toHaveBeenCalledTimes(2)
})

it('asks the CLI again after 8 s while a session works, else after 60 s, and signals only a change', async () => {
  vi.useFakeTimers()
  mock.sessions.mockClear().mockResolvedValue([{ name: 'a', status: 'processing' }])
  mock.emitRefresh.mockClear()
  startSessionReconciler()
  await vi.advanceTimersByTimeAsync(0)
  expect(mock.emitRefresh.mock.calls).toEqual([['sessions']])
  await vi.advanceTimersByTimeAsync(8_000)
  expect(mock.sessions).toHaveBeenCalledTimes(2)
  expect(mock.emitRefresh).toHaveBeenCalledTimes(1)

  mock.sessions.mockResolvedValue([{ name: 'a', status: 'idle' }])
  await vi.advanceTimersByTimeAsync(8_000)
  expect(mock.emitRefresh).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(59_000)
  expect(mock.sessions).toHaveBeenCalledTimes(3)

  vi.spyOn(console, 'error').mockImplementationOnce(() => {})
  mock.sessions.mockRejectedValueOnce(new Error('no CLI'))
  await vi.advanceTimersByTimeAsync(1_000 + 60_000)
  expect(mock.sessions).toHaveBeenCalledTimes(5)
})
