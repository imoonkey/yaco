import { lookOf, mostUrgentAgent, type AgentLook, type AgentLooks } from './agentLook'
import type { TaskGraphModel, TaskGraphTask } from './taskGraphModel'

export const NOW_GROUPS = ['Needs you', 'Your turn', 'Working', 'Nobody works on it', 'Blocked', 'Can start now'] as const
export type NowGroup = (typeof NOW_GROUPS)[number]
export type NowRow = { task: TaskGraphTask; agent?: string; look?: AgentLook }

const isOpen = (task?: TaskGraphTask) => task?.state !== 'done' && task?.state !== 'cancelled'

function dependenciesAreClosed(task: TaskGraphTask, { tasks }: TaskGraphModel): boolean {
  const seen = new Set<string>()
  for (let at: TaskGraphTask | undefined = task; at && !seen.has(at.id); at = at.parent ? tasks.get(at.parent) : undefined) {
    seen.add(at.id)
    if (at.depends.some(id => isOpen(tasks.get(id)))) return false
  }
  return true
}

/** The open tasks by what happens with them. A task has a row for each agent that works or waits;
 * only when there is none, it has one row for itself. A group has only rows for its agents. */
export function nowRows(graph: TaskGraphModel, looks: AgentLooks): Map<NowGroup, NowRow[]> {
  const groups = new Map<NowGroup, NowRow[]>(NOW_GROUPS.map(group => [group, []]))
  const add = (group: NowGroup, row: NowRow) => groups.get(group)!.push(row)

  for (const id of graph.layout.visibleOrder) {
    const task = graph.tasks.get(id)!
    if (task.workset === 'archive' || !isOpen(task)) continue
    let isActive = false
    for (const agent of task.agents) {
      const look = looks?.get(agent)
      if (!look || look.group === 'Quiet') continue
      isActive = true
      add(look.group, { task, agent, look })
    }
    if (isActive || task.hasChildren) continue
    const agent = looks && task.agents.length > 0 ? mostUrgentAgent(looks, task.agents) : undefined
    const row: NowRow = { task, agent, look: looks && agent ? lookOf(looks, agent) : undefined }
    // While the sessions are not known, nobody can say that no one works on it.
    if (task.state === 'running') add(looks ? 'Nobody works on it' : 'Working', looks ? row : { task, agent: task.agents[0] })
    else if (task.state === 'blocked') add('Blocked', row)
    else if (task.workset === 'active' && dependenciesAreClosed(task, graph)) add('Can start now', { task })
  }

  // The longest wait first, as in the Sessions list.
  for (const group of ['Needs you', 'Your turn'] as const) groups.get(group)!.sort((a, b) => a.look!.since - b.look!.since)
  return groups
}
