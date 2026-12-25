import { foldWidth } from '../lib/cjk'
import type { TaskGraphModel, TaskGraphTask } from './taskGraphModel'

export type Selection = string | null

export type HighlightModel = {
  activeTaskIds: Set<string>
  upstreamTaskIds: Set<string>
  downstreamTaskIds: Set<string>
  directTaskIds: Set<string>
  activeEdgeIds: Set<string>
  directEdgeIds: Set<string>
  dimUnrelated: boolean
}

export const EMPTY_HIGHLIGHT: HighlightModel = {
  activeTaskIds: new Set(),
  upstreamTaskIds: new Set(),
  downstreamTaskIds: new Set(),
  directTaskIds: new Set(),
  activeEdgeIds: new Set(),
  directEdgeIds: new Set(),
  dimUnrelated: false,
}

function reach(taskId: string, links: Map<string, string[]>): Set<string> {
  const visited = new Set<string>()
  const stack = [...(links.get(taskId) ?? [])]
  while (stack.length) {
    const id = stack.pop()!
    if (visited.has(id)) continue
    visited.add(id)
    stack.push(...(links.get(id) ?? []))
  }
  return visited
}

export function taskOpacity(id: string, highlight: HighlightModel): number {
  if (!highlight.dimUnrelated || highlight.activeTaskIds.has(id) || highlight.directTaskIds.has(id)) return 1
  return highlight.upstreamTaskIds.has(id) || highlight.downstreamTaskIds.has(id) ? 0.55 : 0.22
}

export function computeHighlight(selection: Selection, model: TaskGraphModel): HighlightModel {
  if (!selection) return EMPTY_HIGHLIGHT

  const task = model.tasks.get(selection)
  if (!task) return EMPTY_HIGHLIGHT

  if (task.hasChildren) {
    const subtreeIds = new Set(model.subtreeIdsByTask.get(selection) ?? [selection])

    const upstream = new Set<string>()
    const downstream = new Set<string>()
    for (const tid of subtreeIds) {
      for (const dep of model.dependenciesByTask.get(tid) ?? []) {
        if (!subtreeIds.has(dep)) upstream.add(dep)
      }
      for (const dep of (model.dependentsByTask.get(tid) ?? [])) {
        if (!subtreeIds.has(dep)) downstream.add(dep)
      }
    }

    const activeEdgeIds = new Set(model.layout.edges
      .filter(edge => subtreeIds.has(edge.sourceId) || subtreeIds.has(edge.targetId)).map(edge => edge.id))

    return {
      activeTaskIds: subtreeIds,
      upstreamTaskIds: upstream,
      downstreamTaskIds: downstream,
      directTaskIds: new Set([...upstream, ...downstream]),
      activeEdgeIds,
      directEdgeIds: activeEdgeIds,
      dimUnrelated: true,
    }
  }

  const upstream = reach(selection, model.dependenciesByTask)
  const downstream = reach(selection, model.dependentsByTask)
  const allRelevant = new Set([selection, ...upstream, ...downstream])

  const directTaskIds = new Set<string>([
    ...(model.dependenciesByTask.get(selection) ?? []),
    ...(model.dependentsByTask.get(selection) ?? []),
  ])

  const activeEdges = model.layout.edges.filter(edge => allRelevant.has(edge.sourceId) && allRelevant.has(edge.targetId))

  return {
    activeTaskIds: new Set([selection]),
    upstreamTaskIds: upstream,
    downstreamTaskIds: downstream,
    directTaskIds,
    activeEdgeIds: new Set(activeEdges.map(edge => edge.id)),
    directEdgeIds: new Set(activeEdges.filter(edge => edge.sourceId === selection || edge.targetId === selection).map(edge => edge.id)),
    dimUnrelated: true,
  }
}

export function computeLinkedTaskIds(
  tasks: Map<string, TaskGraphTask>,
  activeSession: string | null | undefined,
): Set<string> {
  const linked = new Set<string>()
  if (!activeSession) return linked
  for (const [id, task] of tasks) {
    if (task.agents.includes(activeSession)) linked.add(id)
  }
  return linked
}

export function searchTasks(query: string, model: TaskGraphModel): string[] {
  if (!query.trim()) return []
  const fold = (text: string) => foldWidth(text).toLowerCase()
  const wanted = fold(query)
  const results: string[] = []
  for (const [id, task] of model.tasks) {
    if ([task.title, id, task.worktree ?? '', ...task.agents, ...task.tags].some(text => fold(text).includes(wanted))) {
      results.push(id)
    }
  }
  return results
}
