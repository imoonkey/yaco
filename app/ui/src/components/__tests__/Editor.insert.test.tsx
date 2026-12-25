// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { act, render, cleanup, fireEvent } from '@testing-library/react'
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
    const onChange = vi.fn()
    const view = render(<Editor content="hello world" filePath="a.md" onChange={onChange} />)
    view.rerender(<Editor content="hello world" filePath="a.md" onChange={onChange} insertText="X" insertRequestKey={222} />)
    expect(docText()).toBe('Xhello world')
    expect(onChange.mock.calls).toEqual([['Xhello world']])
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

describe('an editor that comes back to the screen', () => {
  const type = (insert: string) => act(() => { view().dispatch({ changes: { from: 0, insert }, selection: { anchor: insert.length } }) })
  const back = (content: string, filePath: string) => { cleanup(); render(<Editor content={content} filePath={filePath} />) }

  it('keeps its undo history and its cursor', () => {
    back('text', 'back.ts')
    type('new ')
    back('new text', 'back.ts')
    expect(view().state.selection.main.head).toBe(4)
    act(() => { undo(view()) })
    expect(docText()).toBe('text')
  })

  it('shows the text that the file has now', () => {
    const onChange = vi.fn()
    back('text', 'changed.ts')
    type('new ')
    cleanup()
    render(<Editor content="new text of an agent" filePath="changed.ts" onChange={onChange} />)
    expect(docText()).toBe('new text of an agent')
    expect(onChange).not.toHaveBeenCalled()
    act(() => { undo(view()) })
    expect(docText()).toBe('text of an agent') // Only the edit of the user goes.
  })

  it('does not jump again for the same request', () => {
    const jump = () => render(<Editor content={'1\n2\n3'} filePath="jump.ts" jumpToLine={3} jumpRequestKey={900} />)
    jump()
    act(() => { view().dispatch({ selection: { anchor: 0 } }) })
    cleanup()
    jump()
    expect(view().state.selection.main.head).toBe(0)
  })
})

it('a request without a line takes the focus only', () => {
  render(<Editor content={'1\n2'} filePath="focus.ts" jumpRequestKey={901} />)
  expect(view().hasFocus).toBe(true)
  expect(view().state.selection.main.head).toBe(0)
})

it('reports its scroll again after its file changed during a scroll sync', () => {
  const onViewportLine = vi.fn()
  let sync: ((line: number) => void) | null = null
  const props = { content: '1\n2\n3', onViewportLine, onRegisterSync: (scrollTo: typeof sync) => { sync = scrollTo } }
  const editor = render(<Editor {...props} filePath="a.ts" />)
  sync!(3)
  editor.rerender(<Editor {...props} filePath="b.ts" />)
  view().scrollDOM.dispatchEvent(new Event('scroll'))
  expect(onViewportLine).toHaveBeenCalled()
})

describe('suggestions', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
  const asksFor = async (props: Partial<Parameters<typeof Editor>[0]>, worktree?: string) => {
    vi.useFakeTimers()
    const fetch = vi.fn(async (_url: string) => ({ ok: true, json: async () => ({ enabled: true, prediction: '' }) }))
    vi.stubGlobal('fetch', fetch)
    const all = { content: 'some words here', filePath: 'suggest.md', autocompleteEnabled: true, ...props }
    const editor = render(<Editor {...all} />)
    if (worktree) editor.rerender(<Editor {...all} worktree={worktree} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) }) // The plugin asks first if the server has it.
    act(() => { view().dispatch({ changes: { from: 15, insert: ' a' }, selection: { anchor: 17 }, userEvent: 'input.type' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    return fetch.mock.calls.some(([url]) => url === '/api/autocomplete/complete')
  }
  it.each([
    ['a Markdown file', {}, true],
    ['another file', { filePath: 'suggest.ts' }, false],
    ['a read-only file', { readOnly: true }, false],
    ['the setting off', { autocompleteEnabled: false }, false],
  ])('for %s', async (_, props, asked) => expect(await asksFor(props)).toBe(asked))

  it('stay after a change of the worktree', async () => expect(await asksFor({}, '/w')).toBe(true))
})

it('calls the handlers of the last render', () => {
  const handlers = () => ({ onChange: vi.fn(), onSave: vi.fn(), onFocus: vi.fn(), onCloseRequest: vi.fn(), onViewportLine: vi.fn(), onRegisterSync: vi.fn() })
  const [first, last] = [handlers(), handlers()]
  const editor = render(<Editor content="text" filePath="h.ts" {...first} />)
  Object.values(first).forEach(handler => handler.mockClear())
  editor.rerender(<Editor content="text" filePath="h.ts" {...last} />)
  act(() => { view().dispatch({ changes: { from: 0, insert: 'x' } }) })
  fireEvent.mouseDown(view().contentDOM)
  fireEvent.keyDown(view().contentDOM, { key: 's', ctrlKey: true })
  fireEvent.keyDown(view().contentDOM, { key: 'w', metaKey: true })
  view().scrollDOM.dispatchEvent(new Event('scroll'))
  editor.rerender(<Editor content="text" filePath="h2.ts" {...last} />)
  for (const handler of Object.values(first)) expect(handler).not.toHaveBeenCalled()
  for (const [name, handler] of Object.entries(last)) expect(handler, name).toHaveBeenCalled()
})
