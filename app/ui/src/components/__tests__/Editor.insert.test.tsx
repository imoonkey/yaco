// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { act, render, cleanup } from '@testing-library/react'
import { undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { Editor } from '../Editor'

const offerCopy = vi.hoisted(() => vi.fn())
vi.mock('../../lib/offerCopy', () => ({ offerCopy }))

afterEach(cleanup)

// jsdom has no layout; the editor measures its text when it mounts.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

const docText = () => document.querySelector('.cm-content')?.textContent ?? ''

describe('Editor voice insert', () => {
  it('inserts a request once, also when the editor mounts after it', () => {
    const props = {
      content: 'hello world',
      filePath: 'a.md',
      insertText: ' dictated',
      insertRequestKey: 111,
    }
    // Its tab was not on screen when the request came.
    const first = render(<Editor {...props} />)
    expect(docText()).toBe(' dictatedhello world')
    first.unmount()
    cleanup()

    // The screen keeps the request, and a new editor must not insert it again.
    render(<Editor {...props} />)
    expect(docText()).toBe('hello world')
  })

  it('inserts a request that arrives while mounted', () => {
    const view = render(<Editor content="hello world" filePath="a.md" />)
    view.rerender(<Editor content="hello world" filePath="a.md" insertText="X" insertRequestKey={222} />)
    expect(docText()).toBe('Xhello world')
  })

  it('offers a copy of the text in place of an insert into a read-only file', () => {
    const view = render(<Editor content="hello world" filePath="a.md" readOnly />)
    view.rerender(<Editor content="hello world" filePath="a.md" readOnly insertText="X" insertRequestKey={223} />)
    expect(docText()).toBe('hello world')
    expect(offerCopy).toHaveBeenCalledWith(expect.any(String), 'X')
  })
})

const view = () => EditorView.findFromDOM(document.querySelector('.cm-editor')!)!

it('an undo does not bring back the text of another worktree', () => {
  const editor = render(<Editor content="primary" filePath="a.md" worktree={null} />)
  editor.rerender(<Editor content="other" filePath="a.md" worktree="/w" />)
  act(() => { undo(view()) })
  expect(view().state.doc.toString()).toBe('other')
})

describe('a file with CRLF', () => {
  it('keeps its line ends in an edit', () => {
    const onChange = vi.fn()
    render(<Editor content={'a\r\nb\r\n'} filePath="a.csv" onChange={onChange} />)
    act(() => { view().dispatch({ changes: { from: 1, insert: 'x\ny' } }) })
    expect(onChange).toHaveBeenLastCalledWith('ax\r\ny\r\nb\r\n')
  })

  it('shows a change on disk without new lines', () => {
    const editor = render(<Editor content={'a\r\nb\r\nc\r\n'} filePath="a.csv" />)
    editor.rerender(<Editor content={'a\r\nX\r\nc\r\n'} filePath="a.csv" />)
    expect(view().state.doc.toString()).toBe('a\nX\nc\n')
  })
})
