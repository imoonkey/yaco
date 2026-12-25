// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ApiError } from '../../lib/apiError'
import { StatusBar } from '../StatusBar'

const api = vi.hoisted(() => ({ fetchModelChoices: vi.fn(), setSessionModel: vi.fn() }))
vi.mock('../../hooks/useApi', () => api)
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })

const onRefused = vi.fn()
const open = async (context: object, isIdle = true) => {
  render(<StatusBar handle="worker" context={{ tokens: null, ...context }} isIdle={isIdle} onShowChanges={vi.fn()} onRefused={onRefused} />)
  fireEvent.click(screen.getByRole('button', { name: /^Change the model/ }))
  await screen.findByRole('radiogroup', { name: 'Model' })
}
const radio = (name: string | RegExp) => screen.getByRole('radio', { name })
const change = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Change' })

beforeEach(() => {
  api.fetchModelChoices.mockResolvedValue({ models: [{ name: 'GPT-6 Sol', detail: 'Legacy' }, { name: 'GPT-6 Luna', detail: 'Fast' }], efforts: ['low', 'high'] })
  api.setSessionModel.mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('shows what the session has, and says that a change is for it only', async () => {
  await open({ model: 'gpt-6-luna', effort: 'high' })
  expect(radio(/Luna/).getAttribute('aria-checked')).toBe('true')
  expect(radio('high').getAttribute('aria-checked')).toBe('true')
  expect(screen.getByRole('dialog').textContent).toContain('Only for this session')
  expect(change().disabled).toBe(true)
})

it('changes model and effort in one step, and closes', async () => {
  await open({ model: 'gpt-6-luna', effort: 'high' })
  fireEvent.click(radio(/Sol/))
  fireEvent.click(radio('low'))
  fireEvent.click(change())
  expect(api.setSessionModel).toHaveBeenCalledExactlyOnceWith('worker', 'GPT-6 Sol', 'low')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('an effort that the session does not say must be chosen', async () => {
  await open({ model: 'gpt-6-luna', effort: null })
  fireEvent.click(radio(/Sol/))
  expect(change().disabled).toBe(true)
  fireEvent.click(radio('low'))
  expect(change().disabled).toBe(false)
})

it('waits while the agent works', async () => {
  await open({ model: 'gpt-6-luna', effort: 'high' }, false)
  fireEvent.click(radio('low'))
  expect(change().disabled).toBe(true)
  expect(screen.getByRole('dialog').textContent).toContain('when it is done')
})

it('reads the models again when the agent is done, if it was refused before', async () => {
  api.fetchModelChoices.mockRejectedValueOnce(new ApiError(409, { error: 'the session is processing' }))
  const bar = (isIdle: boolean) => <StatusBar handle="worker" context={{ tokens: null, model: 'gpt-6-luna', effort: 'high' }} isIdle={isIdle} onShowChanges={vi.fn()} onRefused={onRefused} />
  const { rerender } = render(bar(false))
  fireEvent.click(screen.getByRole('button', { name: /^Change the model/ }))
  await screen.findByRole('alert')
  rerender(bar(true))
  await screen.findByRole('radiogroup', { name: 'Model' })
  expect(screen.queryByRole('alert')).toBeNull()
  rerender(bar(false))
  expect(api.fetchModelChoices).toHaveBeenCalledTimes(2)
})

it('a refusal stays, and somebody looks at the terminal', async () => {
  api.setSessionModel.mockRejectedValue(new ApiError(409, { error: 'the menu does not offer GPT-6 Sol' }))
  await open({ model: 'gpt-6-luna', effort: 'high' })
  fireEvent.click(radio(/Sol/))
  fireEvent.click(change())
  expect((await screen.findByRole('alert')).textContent).toBe('the menu does not offer GPT-6 Sol')
  expect(onRefused).toHaveBeenCalledOnce()
  expect(change().disabled).toBe(false)
})

it('Escape and a tap beside it close it, and the Escape does not reach the composer', async () => {
  const onKey = vi.fn()
  document.addEventListener('keydown', onKey)
  await open({ model: 'gpt-6-luna' })
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  document.removeEventListener('keydown', onKey)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(onKey).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /^Change the model/ }))
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole('dialog')).toBeNull()
})
