// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PreviewComment, type Picked } from '../PreviewComment'

vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
Element.prototype.scrollIntoView = () => {}
afterEach(cleanup)

const CONTENT = 'a\n\n```\nsame\nother\nsame\n```\n\nb'
function open({ picked = null, keepKey = 'k', onComment = vi.fn(() => null) }: { picked?: Picked | null; keepKey?: string; onComment?: (c: string, l: number, t: string) => string | null } = {}) {
  const block = document.createElement('div')
  block.dataset.sourceLineStart = '3'
  block.dataset.sourceLineEnd = '7'
  document.body.append(block)
  const send = vi.fn()
  const onClose = vi.fn()
  const view = (content: string) => <PreviewComment block={block} picked={picked} html={content} content={content} filePath="d.md" keepKey={keepKey} onComment={onComment} onQuote={{ session: 's', send }} onClose={onClose} />
  const { rerender } = render(view(CONTENT))
  return { block, send, onClose, onComment, show: (content: string) => rerender(view(content)) }
}
const type = (text: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

it('quotes the selected line, not an equal one above it', () => {
  const { send } = open({ picked: { text: 'same', before: 'same\nother\n' } })
  type('why?')
  press('To s')
  expect(send).toHaveBeenCalledWith('d.md:6\n> same\nwhy?')
})

it('does not take the language of a code block for its text', () => {
  const { send } = open({ picked: { text: '```', before: '' } })
  press('To s')
  expect(send).toHaveBeenCalledWith('d.md:4\n> ```\n')
})

it('saves below the line that the block has now', () => {
  const { block, onComment } = open()
  type('why?')
  block.dataset.sourceLineEnd = '9' // The preview moves it after the render.
  press('Save comment')
  expect(onComment).toHaveBeenCalledWith(CONTENT, 9, 'why?')
})

it('saves with Enter, and Shift+Enter or a key of an input method does not', () => {
  const { onComment } = open({ keepKey: 'enter' })
  type('why?')
  const box = screen.getByRole('textbox')
  fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
  fireEvent.keyDown(box, { key: 'Enter', isComposing: true })
  expect(onComment).not.toHaveBeenCalled()
  fireEvent.keyDown(box, { key: 'Enter' })
  expect(onComment).toHaveBeenCalledWith(CONTENT, 7, 'why?')
})

it('saves nothing when its block is gone, and keeps the text', () => {
  const { block, onComment, show } = open({ keepKey: 'gone' })
  type('why?')
  block.remove()
  show('new')
  press('Save comment')
  expect(onComment).not.toHaveBeenCalled()
  cleanup()
  open({ keepKey: 'gone' })
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'why?')
  cleanup()
  open({ keepKey: 'another pane' })
  expect(screen.getByRole('textbox')).toHaveProperty('value', '')
})
