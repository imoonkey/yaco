// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildTaskGraphModel } from '../taskGraphModel'
import { useTaskGraphInteraction } from '../useTaskGraphInteraction'

const task = (parent: string | null) => ({ title: 'T', parent, depends: [], state: 'ready' as const })
const { model } = buildTaskGraphModel({ a: task(null), g: task('a'), 'g-1': task('g') })
const setSelection = vi.fn()
const open = (selection: string | null = null, isMobile = false) =>
  renderHook(() => useTaskGraphInteraction('p', model, isMobile, selection, setSelection)).result

beforeEach(() => { localStorage.clear(); setSelection.mockClear() })
afterEach(cleanup)

describe('the stored view of a project', () => {
  const store = (value: string) => localStorage.setItem('yaco-task-workspace:p', value)
  const shown = () => {
    const { layout, filters, collapsedTaskIds, ganttLeftWidth } = open().current
    return { layout, states: [...filters.states], worksets: [...filters.worksets], collapsed: [...collapsedTaskIds], ganttLeftWidth }
  }
  const DEFAULTS = { layout: 'stacked', states: ['ready', 'running', 'done', 'blocked', 'cancelled'], worksets: ['active', 'backlog'], collapsed: [], ganttLeftWidth: null }

  it.each([
    ['nothing', null],
    ['broken text', '{'],
    ['null', 'null'],
    ['no known value', JSON.stringify({ layout: 'x', phoneLayout: 'x', worksets: ['x'], states: [], collapsedTaskIds: 'x', ganttLeftWidth: -5 })],
  ])('%s gives the defaults', (_, value) => {
    if (value !== null) store(value)
    expect(shown()).toEqual(DEFAULTS)
    cleanup()
    localStorage.clear()
    if (value !== null) store(value)
    expect(open(null, true).current.layout).toBe('now')
  })

  it('comes back, without the values that are not known', () => {
    store(JSON.stringify({ layout: 'gantt', worksets: ['archive', 'x'], states: ['done', 'x'], collapsedTaskIds: ['a'], ganttLeftWidth: 320 }))
    expect(shown()).toEqual({ layout: 'gantt', states: ['done'], worksets: ['archive'], collapsed: ['a'], ganttLeftWidth: 320 })
  })
})

describe('the selection in a fold', () => {
  it.each([
    ['g-1', 'g'],
    ['g', null],
    ['a', null],
  ])('Collapse all with %s selected selects %s', (selection, next) => {
    const view = open(selection)
    act(() => view.current.handleCollapseAll())
    expect([...view.current.collapsedTaskIds]).toEqual(['a', 'g'])
    expect(setSelection.mock.calls).toEqual(next ? [[next]] : [])
  })

  it('goes to a group that closes around it, and stays when that group opens', () => {
    const view = open('g-1')
    act(() => view.current.handleToggleCollapse('a'))
    expect(setSelection.mock.calls).toEqual([['a']])
    act(() => view.current.handleToggleCollapse('a'))
    expect([...view.current.collapsedTaskIds]).toEqual([])
    expect(setSelection).toHaveBeenCalledTimes(1)
  })
})
