// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildTaskGraphModel } from '../taskGraphModel'
import { TaskGraphTooltip } from '../TaskGraphTooltip'

const task = (parent: string | null, state: 'ready' | 'done' = 'ready') => ({ title: 'T', parent, depends: [], state })
const { model } = buildTaskGraphModel({ g: task(null), h: task('g'), h1: task('h', 'done'), h2: task('h'), g1: task('g', 'done') })

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(50)
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const show = (id: string, graphX = 200, graphY = 200) => {
  const view = { clientWidth: 400, clientHeight: 300, scrollLeft: 0, scrollTop: 100 } as HTMLDivElement
  const { container } = render(<TaskGraphTooltip target={{ id, graphX, graphY, graphH: 36 }} graph={model} agentLooks={null} containerRef={{ current: view }} />)
  return container.firstElementChild as HTMLElement
}

it('counts the tasks at the ends of a group', () => {
  expect(show('g').textContent).toContain('2/3 tasks done')
  expect(show('h1').textContent).not.toContain('tasks done')
})

it.each([
  ['above its row', 200, 200, 150, 42],
  ['below a row at the upper edge', 200, 120, 150, 64],
  ['inside at the left', 10, 200, 4, 42],
  ['inside at the right', 395, 200, 296, 42],
  ['inside at the top', 200, 150, 150, 4],
])('is %s', (_, x, y, left, top) => {
  const { style } = show('g', x, y)
  expect([style.left, style.top]).toEqual([`${left}px`, `${top}px`])
})
