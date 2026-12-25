// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect, useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useDictationField } from '../dictation'
import { useTypingAnywhere } from '../useTypingAnywhere'

function Chat({ enabled = true, asks = false }: { enabled?: boolean; asks?: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  useDictationField('a', input, '')
  useTypingAnywhere(root, 'a', enabled, asks)
  useEffect(() => { document.body.tabIndex = -1 }, [])
  return (
    <>
      <div ref={root}>
        <div className="chat-scroller">
          <p>the text</p>
          <a href="#x">a link</a>
          <button type="button">Copy</button>
        </div>
        <div className="chat-composer"><textarea ref={input} aria-label="Message" /></div>
      </div>
      <p>another pane</p>
      <input aria-label="Search" />
    </>
  )
}
afterEach(cleanup)
const has = () => document.activeElement === screen.getByLabelText('Message')
const press = (key: string, more: object = {}) => fireEvent.keyDown(document.activeElement!, { key, ...more })
const clickOn = (text: string) => fireEvent.pointerDown(screen.getByText(text))

it.each([['a', {}], ['你', {}], ['A', { shiftKey: true }], ['Dead', {}], ['v', { metaKey: true }], ['v', { ctrlKey: true }]])('after a click in the text, %s %j goes to the message', (key, more) => {
  render(<Chat />)
  press(key, more)
  expect(has()).toBe(false)
  clickOn('the text')
  press(key, more)
  expect(has()).toBe(true)
})
it.each([[' ', {}], ['PageUp', {}], ['Enter', {}], ['Tab', {}], ['c', { metaKey: true }], ['c', { ctrlKey: true }], ['v', { ctrlKey: true, shiftKey: true }], ['1', { metaKey: true, ctrlKey: true }]])('%s %j does what it does in a page', (key, more) => {
  render(<Chat />)
  clickOn('the text')
  press(key, more)
  expect(has()).toBe(false)
})
it('a letter does not stay on a button that was clicked', () => {
  render(<Chat />)
  clickOn('Copy')
  screen.getByText('Copy').focus()
  press('a')
  expect(has()).toBe(true)
})
it('leaves the keys to another pane, another input and a chat that takes none', () => {
  const { rerender } = render(<Chat enabled={false} />)
  clickOn('the text')
  press('a')
  expect(has()).toBe(false)
  rerender(<Chat />)
  screen.getByLabelText('Search').focus()
  press('a')
  expect(has()).toBe(false)
  screen.getByLabelText('Search').blur()
  clickOn('another pane')
  press('a')
  expect(has()).toBe(false)
})
it('the click that brings the pane to the front counts', () => {
  const { rerender } = render(<Chat enabled={false} />)
  clickOn('the text')
  rerender(<Chat />)
  press('a')
  expect(has()).toBe(true)
})
it.each([['a', {}], ['v', { metaKey: true }]])('%s %j leaves a selection as it is', (key, more) => {
  render(<Chat />)
  clickOn('the text')
  getSelection()!.selectAllChildren(screen.getByText('the text'))
  press(key, more)
  expect(has()).toBe(false)
  getSelection()!.removeAllRanges()
  press(key, more)
  expect(has()).toBe(true)
})

const click = (text: string, more: object = {}) => {
  fireEvent.pointerDown(screen.getByText(text), more)
  fireEvent.click(screen.getByText(text), more)
}
it('the message has the focus when a click in the text ends, so an input method gets the first key', () => {
  render(<Chat />)
  clickOn('the text')
  expect(has()).toBe(false)
  click('the text')
  expect(has()).toBe(true)
})
it('not after a click on a link or a button, with Shift, in another pane, or while text is selected', () => {
  const { rerender } = render(<Chat />)
  for (const text of ['a link', 'Copy', 'another pane']) {
    click(text)
    expect(has()).toBe(false)
  }
  click('the text', { shiftKey: true })
  expect(has()).toBe(false)
  getSelection()!.selectAllChildren(screen.getByText('the text'))
  click('the text')
  expect(has()).toBe(false)
  getSelection()!.removeAllRanges()
  rerender(<Chat enabled={false} />)
  click('the text')
  expect(has()).toBe(false)
})
it.each([[' ', 87.5], ['PageUp', -87.5], ['ArrowUp', -40], ['Home', -1000], ['Enter', null], ['Escape', null], ['Backspace', null]])('%j after that click is a key of the reader, and the message keeps the focus', (key, distance) => {
  render(<Chat />)
  const list = document.querySelector('.chat-scroller')!
  Object.defineProperties(list, { clientHeight: { value: 100 }, scrollHeight: { value: 1000 }, scrollBy: { value: vi.fn() } })
  click('the text')
  expect(press(key)).toBe(false) // The composer and the browser do nothing.
  expect(has()).toBe(true)
  if (distance === null) expect(list.scrollBy).not.toHaveBeenCalled()
  else expect(list.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: distance }))
})
it.each(['a', 'Process', 'Unidentified'])('with %s the user writes, and all keys are those of the message', (key) => {
  render(<Chat />)
  click('the text')
  press(key, { keyCode: 229 })
  expect(press('Enter')).toBe(true)
  expect(press(' ')).toBe(true)
  expect(has()).toBe(true)
})
it('Shift and a press take the caret back to the text, so that a selection can grow from there', () => {
  render(<Chat />)
  const text = screen.getByText('the text').firstChild!
  getSelection()!.collapse(text, 3)
  click('the text')
  getSelection()!.removeAllRanges() // The focus does this in a browser.
  fireEvent.pointerDown(screen.getByText('the text'), { shiftKey: true })
  expect(has()).toBe(false)
  expect([getSelection()!.anchorNode, getSelection()!.anchorOffset]).toEqual([text, 3])
})

it('a question that comes while the user reads leaves the keys those of a reader, and takes no new focus', () => {
  const { rerender } = render(<Chat />)
  click('the text')
  rerender(<Chat asks />)
  expect(press('Enter')).toBe(false)
  expect(press('Escape')).toBe(false)
  expect(has()).toBe(true)
  screen.getByLabelText('Message').blur()
  click('the text')
  press('a')
  expect(has()).toBe(false)
})
