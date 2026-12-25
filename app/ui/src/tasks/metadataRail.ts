import type { TaskGraphTask, Priority } from './taskGraphModel'
import { RAIL_CHAR_W } from './graphType'

export const RAIL_GAP = 5
export const RAIL_PADX = 5

export const PRIORITY_COLOR: Record<Priority, string> = {
  critical: 'var(--sol-red)',
  high: 'var(--sol-orange)',
  normal: 'var(--sol-muted)',
  low: 'var(--sol-base1)',
}

function railItemWidth(text: string): number {
  return Math.ceil(text.length * RAIL_CHAR_W) + RAIL_PADX * 2
}

export type RailItem = { key: string; text: string; color: string; width: number; x: number }

export function buildRail(task: TaskGraphTask, leftBound: number, rightBound: number): RailItem[] {
  const avail = rightBound - leftBound
  if (avail <= 0) return []

  const candidates: Omit<RailItem, 'x'>[] = []
  candidates.push({ key: 'id', text: task.id, color: 'var(--sol-base1)', width: railItemWidth(task.id) })
  if (task.agents.length > 0) {
    const text = task.agents.join(' ')
    candidates.push({ key: 'agent', text, color: 'var(--sol-cyan)', width: railItemWidth(text) })
  }
  if (task.priority !== 'normal') {
    candidates.push({ key: 'priority', text: task.priority, color: PRIORITY_COLOR[task.priority], width: railItemWidth(task.priority) })
  }

  // The first field that does not fit drops itself and all after it, so the id goes last. Nothing
  // is truncated: the tooltip has it all.
  const kept: Omit<RailItem, 'x'>[] = []
  let used = 0
  for (const c of candidates) {
    const add = c.width + (kept.length ? RAIL_GAP : 0)
    if (used + add > avail) break
    used += add
    kept.push(c)
  }
  if (kept.length === 0) return []

  let x = rightBound - used
  return kept.map(c => {
    const item: RailItem = { ...c, x }
    x += c.width + RAIL_GAP
    return item
  })
}
