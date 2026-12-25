// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QuoteButton } from '../QuoteButton'
import { getChatSession, updateChatSession } from '../sessionStore'

function Harness() {
  const rootRef = useRef<HTMLDivElement>(null)
  return (
    <div ref={rootRef}>
      <div data-testid="chat-scroller"><p id="a">First line.</p><p id="b">Second line.</p></div>
      <p id="outside">Outside</p>
      <QuoteButton handle="q-1" rootRef={rootRef} />
    </div>
  )
}
const at = (id: string) => document.getElementById(id)!
const select = async (from: string, to = from, text = at(from).textContent!) => {
  const selection = window.getSelection()!
  selection.setBaseAndExtent(at(from).firstChild!, 0, at(to).firstChild!, 3)
  vi.spyOn(selection, 'toString').mockReturnValue(text)
  await act(async () => { document.dispatchEvent(new Event('selectionchange')); await vi.advanceTimersByTimeAsync(400) })
}
const quote = () => screen.queryByRole('button', { name: 'Quote' })

beforeEach(() => {
  vi.useFakeTimers()
  Element.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, bottom: 100 }) as DOMRect
  Range.prototype.getClientRects = () => [{ bottom: 20, right: 30 }] as unknown as DOMRectList
  updateChatSession('q-1', () => ({ draft: '' }))
})
afterEach(() => { window.getSelection()!.removeAllRanges(); vi.restoreAllMocks(); cleanup(); vi.useRealTimers(); localStorage.clear() })

it('puts the selected text as a quote below the draft, and goes away', async () => {
  updateChatSession('q-1', () => ({ draft: 'before' }))
  render(<Harness />)
  expect(quote()).toBeNull()
  await select('a', 'b', 'First line.\n\nSecond line.\n')
  fireEvent.click(quote()!)
  expect(getChatSession('q-1').draft).toBe('before\n\n> First line.\n>\n> Second line.\n')
  expect(quote()).toBeNull()
})

it('goes above the start of an answer, which stays the last thing', async () => {
  updateChatSession('q-1', () => ({ draft: '> Which port?\nMy answer: ' }))
  render(<Harness />)
  await select('a', 'b', 'First line.')
  fireEvent.click(quote()!)
  expect(getChatSession('q-1').draft).toBe('> First line.\n\n\n> Which port?\nMy answer: ')
})

it('is there only for a selection inside the text of the chat', async () => {
  render(<Harness />)
  await select('a', 'outside')
  expect(quote()).toBeNull()
  await select('outside')
  expect(quote()).toBeNull()
  await select('a', 'a', '  ')
  expect(quote()).toBeNull()
})

it('goes away with the selection, but not before a tap on it has arrived', async () => {
  render(<Harness />)
  await select('a')
  window.getSelection()!.removeAllRanges() // A phone does so at the start of the tap.
  act(() => { document.dispatchEvent(new Event('selectionchange')) })
  expect(quote()).toBeTruthy()
  await act(() => vi.advanceTimersByTimeAsync(400))
  expect(quote()).toBeNull()
})
