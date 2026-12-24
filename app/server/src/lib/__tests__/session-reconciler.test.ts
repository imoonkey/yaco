import { afterEach, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({ sessions: vi.fn(), emitRefresh: vi.fn() }))
vi.mock('../projects', () => ({ loadProjects: async () => [] }))
vi.mock('../agent', () => ({ fetchAllSessionsFromCli: mock.sessions }))
vi.mock('../notify', () => ({ emitRefresh: mock.emitRefresh }))

import { startSessionReconciler, stopSessionReconciler } from '../session-reconciler'

afterEach(() => {
  stopSessionReconciler()
  vi.useRealTimers()
})

it('asks the CLI again after 8 s while a session works, else after 60 s, and signals only a change', async () => {
  vi.useFakeTimers()
  mock.sessions.mockResolvedValue([{ name: 'a', status: 'processing' }])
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
