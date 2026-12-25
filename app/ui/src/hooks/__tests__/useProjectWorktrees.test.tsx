// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'

const signals = new Map<string, () => void>()
vi.mock('../useSSE', () => ({
  readFailed: () => {},
  useSSERefresh: (channel: string, callback: () => void) => { signals.set(channel, callback) },
}))
const { useProjectWorktrees } = await import('../useProjectWorktrees')

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const answer = (id: string) => ({ ok: true, json: async () => ({ worktrees: [{ id }] }) })

it('many file changes during a slow answer cost one more request', async () => {
  const resolvers: Array<(v: unknown) => void> = []
  vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { resolvers.push(resolve) })))
  const { result } = renderHook(() => useProjectWorktrees('p'))
  act(() => { for (let i = 0; i < 5; i++) signals.get('filetree')!() })
  expect(resolvers).toHaveLength(1)
  await act(async () => { resolvers[0](answer('/a')) })
  expect(result.current.worktrees).toEqual([{ id: '/a' }])
  expect(resolvers).toHaveLength(2)
})

it('shows no worktree of the project before', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => answer(url)))
  const { result, rerender } = renderHook(({ name }) => useProjectWorktrees(name), { initialProps: { name: 'a' } })
  await waitFor(() => expect(result.current.worktrees).toEqual([{ id: '/api/worktrees/a' }]))
  rerender({ name: 'b' })
  expect(result.current.worktrees).toEqual([])
  await waitFor(() => expect(result.current.worktrees).toEqual([{ id: '/api/worktrees/b' }]))
})
