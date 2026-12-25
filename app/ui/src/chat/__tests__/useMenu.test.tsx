// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ fetchMenu: vi.fn() }))
vi.mock('../../hooks/useApi', () => api)
import { setAgentView, useAgentView } from '../agentView'
import { useReturnToChat, visitTerminal } from '../useMenu'

const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const mount = () => renderHook(() => {
  const view = useAgentView()
  useReturnToChat('a-1', view === 'terminal')
  return view
})

beforeEach(() => { vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })); vi.useFakeTimers(); act(() => setAgentView('chat')); api.fetchMenu.mockReset().mockResolvedValue({ closes: true }) })
afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear(); vi.unstubAllGlobals() })

it('is in Chat again when the menu closes', async () => {
  const { result } = mount()
  act(() => visitTerminal('a-1'))
  await tick(3000)
  expect(result.current).toBe('terminal')
  api.fetchMenu.mockResolvedValue(null)
  await tick(800)
  expect(result.current).toBe('chat')
})

it('stays where the user went by hand', async () => {
  const { result } = mount()
  act(() => visitTerminal('a-1'))
  await tick(800)
  act(() => setAgentView('chat'))
  act(() => setAgentView('terminal'))
  api.fetchMenu.mockReset().mockResolvedValue(null)
  await tick(3000)
  expect(result.current).toBe('terminal')
  expect(api.fetchMenu).not.toHaveBeenCalled()
})

it('stays when the look fails', async () => {
  const { result } = mount()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  api.fetchMenu.mockRejectedValue(new Error('offline'))
  act(() => visitTerminal('a-1'))
  await tick(3000)
  expect(result.current).toBe('terminal')
})
