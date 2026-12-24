import { expect, it } from 'vitest'
import type { GraphLayout } from './taskGraphModel'
import { edgesInWindow, groupsInWindow, nodesInWindow, rowWindow, scrollStep } from './rowWindow'

const HEIGHT = 100 * 40
const layout = {
  nodes: new Map(Array.from({ length: 100 }, (_, i) => [`t${i}`, { id: `t${i}`, x: 0, y: i * 40, width: 280, height: 36, depth: 0 }])),
  groups: [{ id: 'long', guideY1: 0, guideY2: HEIGHT }, { id: 'first', guideY1: 0, guideY2: 80 }],
  edges: [{ id: 'through', sourceId: 't99', targetId: 't0' }, { id: 'above', sourceId: 't0', targetId: 't1' }],
} as unknown as GraphLayout

it('covers the view at each scroll position, with a margin of a step', () => {
  for (let scrollTop = 0; scrollTop <= HEIGHT - 600; scrollTop += 7) {
    const { top, bottom } = rowWindow(scrollStep(scrollTop), 600, HEIGHT)
    expect(top).toBeLessThanOrEqual(scrollTop - 1)
    expect(bottom).toBeGreaterThanOrEqual(scrollTop + 600 + 400)
  }
})

it('shows the end of a graph that became shorter than the scroll position', () => {
  const window = rowWindow(scrollStep(9000), 600, HEIGHT)
  expect(window.top).toBeLessThan(HEIGHT - 600)
  expect(nodesInWindow(layout, window).at(-1)?.id).toBe('t99')
})

it('has the rows of the window, the row with the focus, and what passes through', () => {
  const window = { top: 2000, bottom: 2100 }
  expect(nodesInWindow(layout, window, 't3').map(n => n.id)).toEqual(['t3', 't50', 't51', 't52'])
  expect(groupsInWindow(layout, window).map(g => g.id)).toEqual(['long'])
  expect(edgesInWindow(layout, window).map(e => e.id)).toEqual(['through'])
})
