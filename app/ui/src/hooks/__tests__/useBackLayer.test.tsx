// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useBackLayer } from '../useBackLayer'

function Layer({ open = true, close }: { open?: boolean; close: () => void }) {
  useBackLayer(open, close)
  return null
}
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 60)))
const back = async () => { window.history.back(); await settle() }
const layers = () => (window.history.state as { layers?: number } | null)?.layers ?? 0

beforeEach(() => { Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 }) })
afterEach(async () => { cleanup(); await settle(); expect(layers()).toBe(0) })

it('closes the newest layer, one for each press', async () => {
  const pane = vi.fn(), dialog = vi.fn()
  render(<><Layer close={pane} /><Layer close={dialog} /></>)
  await settle()
  expect(layers()).toBe(2)
  await back()
  expect([pane.mock.calls.length, dialog.mock.calls.length]).toEqual([0, 1])
  await back()
  expect([pane.mock.calls.length, dialog.mock.calls.length]).toEqual([1, 1])
})

it('leaves no entry of a layer that the user closed in the page', async () => {
  const close = vi.fn()
  const view = render(<Layer close={close} />)
  await settle()
  view.rerender(<Layer open={false} close={close} />)
  await settle()
  expect(layers()).toBe(0)
  expect(close).not.toHaveBeenCalled()
})

it('a layer that opens while the entry of another one goes away stays open', async () => {
  const menu = vi.fn(), dialog = vi.fn()
  const view = render(<><Layer close={menu} /><Layer open={false} close={dialog} /></>)
  await settle()
  view.rerender(<><Layer open={false} close={menu} /><Layer open={false} close={dialog} /></>)
  await act(() => new Promise(resolve => setTimeout(resolve, 1)))
  view.rerender(<><Layer open={false} close={menu} /><Layer close={dialog} /></>)
  await settle()
  expect(layers()).toBe(1)
  expect(dialog).not.toHaveBeenCalled()
  await back()
  expect(dialog).toHaveBeenCalledOnce()
})

it('does nothing without a touch screen', async () => {
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 0 })
  render(<Layer close={() => {}} />)
  await settle()
  expect(layers()).toBe(0)
})
