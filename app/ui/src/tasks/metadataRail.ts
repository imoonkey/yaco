import type { TaskGraphTask, Priority } from './taskGraphModel'
import { RAIL_CHAR_W } from './graphType'
import type { StateKind } from '../components/StateMark'
import { lookOf, looksForTask, mostUrgentAgent, type AgentLooks } from './agentLook'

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

/** The width of the mark that stands for the agents where their names have no room. */
export const AGENT_MARK_W = 12
const CHIP_MARK_W = AGENT_MARK_W + 3

export type RailItem = { key: string; text: string; color: string; mark?: StateKind; width: number; x: number }

export function buildRail(task: TaskGraphTask, leftBound: number, rightBound: number, agentLooks: AgentLooks = null): RailItem[] {
  let room = rightBound - leftBound
  const takeAll = (items: Omit<RailItem, 'x'>[]): Omit<RailItem, 'x'>[] => {
    const used = items.reduce((sum, item) => sum + item.width + RAIL_GAP, 0)
    if (used - RAIL_GAP > room) return []
    room -= used
    return items
  }
  const chip = (key: string, text: string, color: string, mark?: StateKind) =>
    ({ key, text, color, mark, width: railItemWidth(text) + (mark ? CHIP_MARK_W : 0) })

  const looks = looksForTask(agentLooks, task.state)
  let agents = takeAll(task.agents.map(name => {
    const mark = looks ? lookOf(looks, name).kind : undefined
    return chip(`agent:${name}`, name, mark === 'gone' ? 'var(--sol-base1)' : 'var(--sol-cyan)', mark)
  }))
  if (looks && task.agents.length > 0 && agents.length === 0) {
    agents = takeAll([{ key: 'agents', text: '', color: '', mark: lookOf(looks, mostUrgentAgent(looks, task.agents)).kind, width: AGENT_MARK_W }])
  }
  const priority = task.priority === 'normal' ? [] : takeAll([chip('priority', task.priority, PRIORITY_COLOR[task.priority])])
  const id = takeAll([chip('id', task.id, 'var(--sol-base1)')])

  // Nothing is truncated: the tooltip has it all.
  const kept = [...id, ...agents, ...priority]
  let x = rightBound - kept.reduce((sum, item) => sum + item.width + RAIL_GAP, -RAIL_GAP)
  return kept.map(c => {
    const item: RailItem = { ...c, x }
    x += c.width + RAIL_GAP
    return item
  })
}
