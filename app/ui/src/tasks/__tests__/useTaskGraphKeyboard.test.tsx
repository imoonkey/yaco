// @vitest-environment jsdom
import { cleanup, fireEvent, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { buildTaskGraphModel, computeDisplayLayout, type TaskState } from '../taskGraphModel'
import { useTaskGraphKeyboard } from '../useTaskGraphKeyboard'

const task = (title: string, parent: string | null = null, state: TaskState = 'ready') => ({ title, parent, depends: [], state })
const { model } = buildTaskGraphModel({
  g: task('1'), g1: task('1', 'g'), g2: task('2', 'g'),
  k: task('2'), k1: task('1', 'k'),
  s: task('3'),
  hidden: task('4', null, 'done'),
})
const folded = new Set(['k'])
const filters = new Set<TaskState>(['ready'])
const layout = computeDisplayLayout(model, { collapsedTaskIds: folded, filters })

afterEach(cleanup)

const press = (selection: string | null, key: string, shiftKey = false, shown = layout) => {
  const calls: string[] = []
  const act = (name: string) => vi.fn((id?: string) => { calls.push(`${name} ${id}`) })
  renderHook(() => useTaskGraphKeyboard(model, shown, selection, folded, {
    setSelection: () => {}, clearTooltip: () => {}, handleCollapseAll: () => {}, handleExpandAll: () => {},
    handleNavigate: act('go'), handleToggleCollapse: act('fold'),
  }, () => {}))
  fireEvent.keyDown(document.body, { key, shiftKey })
  return calls.join()
}

it('shows these rows', () => expect(layout.visibleOrder).toEqual(['g', 'g1', 'g2', 'k', 's']))

it.each([
  ['Tab', null, 'go g'], ['Tab', 'g', 'go g1'], ['Tab', 's', 'go g'], ['Tab', 'hidden', 'go g'],
  ['ArrowDown', null, ''], ['ArrowDown', 'g', 'go g1'], ['ArrowDown', 's', ''], ['ArrowDown', 'hidden', ''],
  ['ArrowUp', 'g1', 'go g'], ['ArrowUp', 'g', ''], ['ArrowUp', 'hidden', ''],
  ['ArrowLeft', 'g', 'fold g'], ['ArrowLeft', 'k', 'go g'], ['ArrowLeft', 'g2', 'go g'], ['ArrowLeft', 's', 'go k'], ['ArrowLeft', 'hidden', ''],
  ['ArrowRight', 'k', 'fold k'], ['ArrowRight', 'g', 'go g1'], ['ArrowRight', 'g1', ''], ['ArrowRight', 's', ''], ['ArrowRight', 'hidden', ''],
  ['Home', 's', 'go g'], ['End', 'g', 'go s'], ['Home', null, ''],
])('%s on %s: %s', (key, selection, expected) => expect(press(selection, key)).toBe(expected))

it.each([[null, 'go g'], ['g', 'go s'], ['g1', 'go g'], ['hidden', 'go s']])('Shift+Tab on %s: %s', (selection, expected) => {
  expect(press(selection, 'Tab', true)).toBe(expected)
})

it('goes from a root without children to the next root', () => {
  const { model: roots } = buildTaskGraphModel({ a: task('1'), b: task('2') })
  const calls: string[] = []
  renderHook(() => useTaskGraphKeyboard(roots, computeDisplayLayout(roots, { collapsedTaskIds: new Set(), filters }), 'a', new Set(), {
    setSelection: () => {}, clearTooltip: () => {}, handleCollapseAll: () => {}, handleExpandAll: () => {},
    handleNavigate: id => { calls.push(id) }, handleToggleCollapse: () => {},
  }, () => {}))
  fireEvent.keyDown(document.body, { key: 'ArrowRight' })
  expect(calls).toEqual(['b'])
})

it.each(['Tab', 'Home', 'End', 'ArrowDown', 'ArrowRight'])('%s in a graph without rows does nothing', (key) => {
  const empty = computeDisplayLayout(model, { collapsedTaskIds: folded, filters: new Set() })
  expect(press('g1', key, false, empty)).toBe('')
})
