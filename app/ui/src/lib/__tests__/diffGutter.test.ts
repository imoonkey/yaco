// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { EditorView } from '@codemirror/view'
import { diffGutterExtension, setDiffData } from '../diffGutter'
import { buildEditorBufferDiff } from '../editorBufferDiff'

const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`)

const before = numbered(80)
const after = [...before]
after.splice(60, 0, ...Array.from({ length: 25 }, (_, i) => `more ${i + 1}`))
after.splice(29, 2)
after[4] = 'line five'

let view: EditorView
beforeEach(() => {
  // jsdom measures no text.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList
  view = new EditorView({ doc: after.join('\n'), extensions: diffGutterExtension(), parent: document.body })
  view.dispatch({ effects: setDiffData.of(buildEditorBufferDiff('a.ts', before.join('\n'), after.join('\n')).hunks) })
})
afterEach(() => view.destroy())

const marker = (kind: string) => view.dom.querySelector<HTMLElement>(`.cm-diff-${kind}`)
const popup = () => view.dom.querySelector<HTMLElement>('.cm-diff-popup')
const press = (el: HTMLElement) => el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientY: 0 }))
const nav = (title: string) => popup()!.querySelector<HTMLButtonElement>(`[title="${title}"]`)!
const head = () => popup()!.querySelector('.cm-diff-popup-header')!.textContent
const rows = () => [...popup()!.querySelectorAll('.cm-diff-popup-line')].map(row => [
  row.className.replace('cm-diff-popup-line cm-diff-popup-', ''),
  row.querySelector('.cm-diff-popup-linenum')!.textContent,
  [...row.childNodes].slice(1).map(node => node.textContent).join(''),
])

/** The layout of jsdom is empty, so a press in the gutter is always on the first line. */
function open(): void {
  view.dispatch({ changes: { from: 0, to: view.state.doc.line(5).from } })
  view.dispatch({ effects: setDiffData.of(buildEditorBufferDiff('a.ts', before.slice(4).join('\n'), after.slice(4).join('\n')).hunks) })
  press(view.dom.querySelector<HTMLElement>('.cm-diff-gutter')!)
}

it('marks each kind of change in the gutter', () => {
  expect(marker('modified')!.outerHTML).toBe('<div class="cm-diff-modified"></div>')
  expect(marker('deleted')!.outerHTML).toBe('<div class="cm-diff-deleted"></div>')
  expect(view.dom.querySelectorAll('.cm-diff-modified-line')).toHaveLength(1)
})

it('shows a change, a deletion and an addition, from the first to the last', () => {
  open()
  expect(head()).toMatch(/^Changed@@ .* @@.*↑↓1\/3×$/)
  expect(popup()!.style.borderLeftColor).toBe('var(--sol-blue)')
  expect(rows()).toEqual([
    ['del', '1', 'line 5'], ['add', '1', 'line five'],
    ['normal', '2', 'line 6'], ['normal', '3', 'line 7'], ['normal', '4', 'line 8'],
  ])
  const words = [...popup()!.querySelectorAll<HTMLElement>('.cm-diff-popup-line > span:not(.cm-diff-popup-linenum)')]
  expect(words.filter(word => word.style.backgroundColor).map(word => word.textContent)).toEqual(['5', 'five'])
  expect(words.map(word => word.style.backgroundColor).join()).toMatch(/tint-red.*tint-green/)
  expect([nav('Previous change').disabled, nav('Next change').disabled]).toEqual([true, false])

  nav('Next change').click()
  expect(head()).toBe('Deleted2 lines deleted nearby↑↓2/3×')
  expect(rows()).toEqual([
    ['normal', '23', 'line 27'], ['normal', '24', 'line 28'], ['normal', '25', 'line 29'],
    ['del', '26', 'line 30'], ['del', '27', 'line 31'],
    ['normal', '26', 'line 32'], ['normal', '27', 'line 33'], ['normal', '28', 'line 34'],
  ])
  expect([nav('Previous change').disabled, nav('Next change').disabled]).toEqual([false, false])
  expect(popup()!.previousElementSibling!.textContent).toBe('line 32')

  nav('Next change').click()
  expect(head()).toMatch(/^Added@@ .* @@.*↑↓3\/3×$/)
  expect([nav('Previous change').disabled, nav('Next change').disabled]).toEqual([false, true])
  expect(popup()!.previousElementSibling!.textContent).toBe('more 1')

  nav('Previous change').click()
  expect(head()).toContain('2/3')
  popup()!.querySelector<HTMLElement>('.cm-diff-popup-close')!.click()
  expect(popup()).toBeNull()
})

it('shows the rows after the first 20 on a click', () => {
  open()
  nav('Next change').click()
  nav('Next change').click()
  expect(rows()).toHaveLength(20)
  expect(rows()[3]).toEqual(['add', '55', 'more 1'])
  const more = popup()!.querySelector<HTMLElement>('.cm-diff-popup-showmore')!
  expect(more.textContent).toBe('Show 11 more lines')
  more.click()
  expect(rows()).toHaveLength(31)
  expect(rows().at(-1)).toEqual(['normal', '82', 'line 63'])
  expect(popup()!.querySelector('.cm-diff-popup-showmore')).toBeNull()
})
