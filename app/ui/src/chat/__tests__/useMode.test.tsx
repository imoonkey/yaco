// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ fetchMode: vi.fn() }))
vi.mock('../../hooks/useApi', () => api)
import type { SessionContext } from '../transcript'
import { useMode } from '../useMode'

const PLAN = { text: 'plan mode on', tone: 'plan' } as const
const AUTO = { text: 'auto mode on', tone: 'auto' } as const
type Mode = SessionContext['mode']
const mount = (props: { logged: Mode; status: string; visible: boolean }) => renderHook(p => useMode('a-1', p.logged, p.status, p.visible), { initialProps: props })
const settle = () => act(async () => {})

beforeEach(() => { api.fetchMode.mockReset().mockResolvedValue(PLAN) })
afterEach(cleanup)

it('the terminal is newer than the log', async () => {
  const { result } = mount({ logged: AUTO, status: '1', visible: true })
  expect(result.current).toEqual(AUTO)
  await settle()
  expect(result.current).toEqual(PLAN)
})

it('a mode that the log brings later is newer than the look', async () => {
  const { result, rerender } = mount({ logged: undefined, status: '1', visible: true })
  await settle()
  rerender({ logged: AUTO, status: '1', visible: true })
  expect(result.current).toEqual(AUTO)
})

it('a look after the log brought a mode is newer again', async () => {
  const { result, rerender } = mount({ logged: AUTO, status: '1', visible: true })
  await settle()
  rerender({ logged: PLAN, status: '1', visible: true })
  api.fetchMode.mockResolvedValue(AUTO)
  fireEvent.focus(window)
  await settle()
  expect(result.current).toEqual(AUTO)
})

it('the default mode is known too, and an unknown one leaves the log', async () => {
  api.fetchMode.mockResolvedValue(null)
  const { result, rerender } = mount({ logged: AUTO, status: '1', visible: true })
  await settle()
  expect(result.current).toBeNull()
  api.fetchMode.mockResolvedValue(undefined)
  rerender({ logged: PLAN, status: '2', visible: true })
  await settle()
  expect(result.current).toEqual(PLAN)
})

it('looks once for each status and each return to the window, and not while hidden', async () => {
  const { rerender } = mount({ logged: AUTO, status: '1', visible: false })
  await settle()
  expect(api.fetchMode).not.toHaveBeenCalled()
  rerender({ logged: AUTO, status: '1', visible: true })
  rerender({ logged: AUTO, status: '1', visible: true })
  await settle()
  expect(api.fetchMode).toHaveBeenCalledTimes(1)
  rerender({ logged: AUTO, status: '2', visible: true })
  fireEvent.focus(window)
  await settle()
  expect(api.fetchMode).toHaveBeenCalledTimes(3)
})
