// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { Editor } from '../Editor'

const offerCopy = vi.hoisted(() => vi.fn())
vi.mock('../../lib/offerCopy', () => ({ offerCopy }))

afterEach(cleanup)

// jsdom has no layout; the editor measures its text when it mounts.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

const docText = () => document.querySelector('.cm-content')?.textContent ?? ''

describe('Editor voice insert', () => {
  it('does not replay a pending insert request when the editor remounts', () => {
    const props = {
      content: 'hello world',
      filePath: 'a.md',
      insertText: ' dictated',
      insertRequestKey: 111,
    }
    // First mount: the request predates this editor — nothing is inserted.
    const first = render(<Editor {...props} />)
    expect(docText()).toBe('hello world')
    first.unmount()
    cleanup()

    // Remount with the SAME pending request: still nothing.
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
