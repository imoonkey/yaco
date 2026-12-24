import type { LayoutNode } from './taskGraphModel'

type Rows = Map<string, LayoutNode>

/** How far most rows of the view (`top` to `bottom`) moved between two layouts. A row
 *  that changed its place by itself does not count as long as the others agree. */
export function viewShift(before: Rows, after: Rows, top: number, bottom: number): number {
  const votes = new Map<number, number>()
  for (const [id, row] of before) {
    const now = after.get(id)
    if (!now || row.y + row.height <= top || row.y >= bottom) continue
    votes.set(now.y - row.y, (votes.get(now.y - row.y) ?? 0) + 1)
  }
  let best = 0
  for (const [shift, count] of votes) if (count > (votes.get(best) ?? 0)) best = shift
  return best
}
