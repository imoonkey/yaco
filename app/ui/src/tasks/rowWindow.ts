import type { GraphLayout, LayoutEdge, LayoutGroup, LayoutNode } from './taskGraphModel'

/** The part of the graph that is in the DOM, in graph coordinates. */
export type RowWindow = { top: number; bottom: number }

/** The window moves in steps of this height, so that most scroll events render nothing. */
const SCROLL_STEP = 400

export const scrollStep = (scrollTop: number): number => Math.floor(scrollTop / SCROLL_STEP)

/** The view at a scroll step, with one step more on each side. A graph that became shorter
 *  than the scroll position shows its end, as the browser does. */
export function rowWindow(step: number, viewHeight: number, graphHeight: number): RowWindow {
  const top = Math.max(0, Math.min(step * SCROLL_STEP, graphHeight - viewHeight))
  return { top: top - SCROLL_STEP, bottom: top + viewHeight + 2 * SCROLL_STEP }
}

const meets = (window: RowWindow, y1: number, y2: number) =>
  Math.max(y1, y2) >= window.top && Math.min(y1, y2) <= window.bottom

/** The rows in the window, and the row `focused`: without its element the focus is lost. */
export const nodesInWindow = (layout: GraphLayout, window: RowWindow, focused: string | null = null): LayoutNode[] =>
  [...layout.nodes.values()].filter(n => n.id === focused || meets(window, n.y, n.y + n.height))

export const groupsInWindow = (layout: GraphLayout, window: RowWindow): LayoutGroup[] =>
  layout.groups.filter(g => meets(window, g.guideY1, g.guideY2))

/** Also the edges that only pass through: both ends can be outside the window. */
export const edgesInWindow = (layout: GraphLayout, window: RowWindow): LayoutEdge[] =>
  layout.edges.filter(e => {
    const source = layout.nodes.get(e.sourceId)!
    const target = layout.nodes.get(e.targetId)!
    return meets(window, source.y + source.height / 2, target.y + target.height / 2)
  })
