// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PromptBar } from '../../chat/PromptBar'
import { ignoreStaleBuild, reloadOnStaleBuild } from '../../lib/staleBuild'
import { useBackLayer } from '../useBackLayer'

function Layer({ open = true, close }: { open?: boolean; close: () => void | false }) {
  useBackLayer(open, close)
  return null
}
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 60)))
const back = async () => { window.history.back(); await settle() }
const layers = () => (window.history.state as { layers?: number } | null)?.layers ?? 0

const touch = (matches: boolean) => vi.stubGlobal('matchMedia', () => ({ matches }))
beforeEach(() => touch(true))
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

it('a layer that must not close keeps its entry and those below it', async () => {
  const pane = vi.fn(), form = vi.fn(() => false as const)
  const view = render(<><Layer close={pane} /><Layer close={form} /></>)
  await settle()
  await back()
  expect(layers()).toBe(2)
  await back()
  expect(form).toHaveBeenCalledTimes(2)
  expect(pane).not.toHaveBeenCalled()
  view.unmount()
})

it('drops an entry that a reload left without a layer', async () => {
  window.history.pushState({ layers: 1 }, '')
  window.dispatchEvent(new PopStateEvent('popstate', { state: { layers: 1 } }))
  await settle()
  expect(layers()).toBe(0)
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
  touch(false)
  render(<Layer close={() => {}} />)
  await settle()
  expect(layers()).toBe(0)
})

it('closes the open prompt list of a chat', async () => {
  const onOpenChange = vi.fn()
  Element.prototype.scrollIntoView = () => {}
  render(<PromptBar prompts={[]} current={null} hasOlder={false} open onOpenChange={onOpenChange} onChoose={vi.fn()} onPrevious={null} onNext={null} waiting={false} />)
  await settle()
  await back()
  expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
})

it('leaves the history alone while the page loads itself again', async () => {
  const view = render(<Layer close={vi.fn()} />)
  await settle()
  const go = vi.spyOn(window.history, 'go')
  const reload = vi.fn(), payload = new Error('gone')
  reloadOnStaleBuild(reload)
  window.dispatchEvent(Object.assign(new Event('vite:preloadError'), { payload }))
  view.unmount()
  await settle()
  expect(reload).toHaveBeenCalledOnce()
  expect(go).not.toHaveBeenCalled()
  go.mockRestore()
  await ignoreStaleBuild(() => Promise.reject(payload)).catch(() => {}) // For the other tests: no reload any more.
  render(<Layer open={false} close={vi.fn()} />)
})
