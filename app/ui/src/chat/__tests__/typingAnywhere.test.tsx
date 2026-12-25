// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect, useRef } from 'react'
import { afterEach, expect, it } from 'vitest'
import { useDictationField } from '../dictation'
import { useTypingAnywhere } from '../useTypingAnywhere'

function Chat({ enabled = true, question = false }: { enabled?: boolean; question?: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  useDictationField('a', input, '')
  useTypingAnywhere(root, 'a', enabled)
  useEffect(() => { document.body.tabIndex = -1 }, [])
  return (
    <>
      <div ref={root}>
        <p>the text</p>
        <button type="button">Copy</button>
        {question && <div data-testid="chat-choices"><button type="button">Blue</button></div>}
        <textarea ref={input} aria-label="Message" />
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
it('leaves the keys to an open question, another pane, another input and a chat that takes none', () => {
  const { rerender } = render(<Chat question />)
  clickOn('the text')
  press('a')
  expect(has()).toBe(false)
  rerender(<Chat enabled={false} />)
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
