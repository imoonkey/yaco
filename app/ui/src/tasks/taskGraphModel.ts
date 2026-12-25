import { PX_PER_UNIT, LEFT_COL_PAD, MIN_BAR } from './taskGraphConstants'
import { computeGanttSchedule, topoSort } from './ganttSchedule'

export type TaskState = 'ready' | 'running' | 'done' | 'blocked' | 'cancelled'

export type Priority = 'critical' | 'high' | 'normal' | 'low'
export type Workset = 'active' | 'backlog' | 'archive'

export type RawTaskEntry = {
  title: string
  description?: string
  parent: string | null
  depends: string[]
  state: TaskState
  scope?: string[]
  acceptCriteria?: string | string[]
  note?: string | null
  blockReason?: string | null
  worktree?: string | null
  estimate?: string | null
  workset?: Workset
  priority?: Priority
  agent?: string | null
  agents?: string[]
  tags?: string[]
}

export type RawTaskMap = Record<string, RawTaskEntry>

export type TaskGraphTask = {
  id: string
  title: string
  description: string | null
  parent: string | null
  depends: string[]
  state: TaskState
  hasChildren: boolean
  worktree: string | null
  blockReason: string | null
  estimate: string | null
  workset: Workset
  priority: Priority
  agents: string[]
  tags: string[]
}

export interface LayoutGroup {
  id: string
  guideX: number
  guideY1: number
  guideY2: number
  childIds: string[]
  progress: { done: number; total: number }
}

export interface LayoutNode {
  id: string
  x: number
  y: number
  width: number
  height: number
  depth: number
}

export interface LayoutEdge {
  id: string
  sourceId: string
  targetId: string
  path: string
  isCycle: boolean
  count: number
  originalEdgeIds?: string[]
}

export interface GraphLayout {
  sections: LayoutSection[]
  groups: LayoutGroup[]
  nodes: Map<string, LayoutNode>
  edges: LayoutEdge[]
  visibleOrder: string[]
  visibleChildrenByTask: Map<string, string[]>
  bounds: { width: number; height: number }
}

export interface LayoutSection {
  id: string
  workset: Workset
  label: string
  x: number
  y: number
  width: number
}

export interface GanttBar {
  x: number
  width: number
  y: number
  state: TaskState
  assumed: boolean
  critical: boolean
  cycle: boolean
  isSummary: boolean
}

export interface GanttLayout extends GraphLayout {
  bars: Map<string, GanttBar>
  ruler: { ticks: { x: number; label: string }[] }
  leftWidth: number
  timeWidth: number
}

export interface TaskGraphModel {
  tasks: Map<string, TaskGraphTask>
  layout: GraphLayout
  dependenciesByTask: Map<string, string[]>
  dependentsByTask: Map<string, string[]>
  childIdsByTask: Map<string, string[]>
  rootIds: string[]
  subtreeIdsByTask: Map<string, string[]>
  aggregateStateByTask: Map<string, TaskState>
  leafProgressByTask: Map<string, { done: number; total: number }>
  cycleEdgeIds: Set<string>
}

export const NODE_WIDTH = 280
export const NODE_HEIGHT = 36
export const NODE_GAP = 6
export const INDENT = 24
export const ROOT_GAP = 28
export const WORKSET_SECTION_HEIGHT = 30
export const GRAPH_PADDING = 12
export const DEPENDS_GUTTER = 32
export const ARC_OFFSET = 18

export const STATE_PRIORITY: Record<TaskState, number> = {
  blocked: 0,
  running: 1,
  ready: 2,
  done: 3,
  cancelled: 4,
}

const WORKSET_PRIORITY: Record<Workset, number> = {
  active: 0,
  backlog: 1,
  archive: 2,
}

const WORKSET_SECTION_LABEL: Partial<Record<Workset, string>> = {
  backlog: 'Backlog',
  archive: 'Archive',
}

/** An explicit `agents` array wins also when it is empty: a cleared list must not come back from
 * an old `agent`. */
export function normalizeAgents(raw: { agents?: string[]; agent?: string | null }): string[] {
  const legacy = typeof raw.agent === 'string' && raw.agent.trim() ? [raw.agent] : []
  const source = Array.isArray(raw.agents) ? raw.agents : legacy
  return [...new Set(source.map(s => String(s).trim()).filter(Boolean))]
}

export function normalizeTasks(raw: RawTaskMap): { tasks: Map<string, TaskGraphTask>; warnings: string[] } {
  const warnings: string[] = []
  const ids = new Set(Object.keys(raw))

  const childrenOf = new Set<string>()
  for (const entry of Object.values(raw)) {
    if (entry.parent && ids.has(entry.parent)) childrenOf.add(entry.parent)
  }

  const tasks = new Map<string, TaskGraphTask>()
  for (const [id, entry] of Object.entries(raw)) {
    const validDeps = entry.depends.filter(dep => {
      if (!ids.has(dep)) {
        warnings.push(`Task "${id}" depends on unknown task "${dep}"`)
        return false
      }
      return true
    })

    if (entry.parent && !ids.has(entry.parent)) {
      warnings.push(`Task "${id}" has unknown parent "${entry.parent}"`)
    }

    tasks.set(id, {
      id,
      title: entry.title,
      description: entry.description ?? null,
      parent: entry.parent && ids.has(entry.parent) ? entry.parent : null,
      depends: validDeps,
      state: entry.state,
      hasChildren: childrenOf.has(id),
      worktree: entry.worktree ?? null,
      blockReason: entry.blockReason ?? null,
      estimate: entry.estimate ?? null,
      workset: entry.workset ?? 'active',
      priority: entry.priority ?? 'normal',
      agents: normalizeAgents(entry),
      tags: entry.tags ?? [],
    })
  }

  return { tasks, warnings }
}

function buildForest(tasks: Map<string, TaskGraphTask>): {
  childIdsByTask: Map<string, string[]>
  rootIds: string[]
} {
  const childIdsByTask = new Map<string, string[]>()
  const rootIds: string[] = []

  for (const [id, task] of tasks) {
    if (!task.parent) {
      rootIds.push(id)
    } else {
      if (!childIdsByTask.has(task.parent)) childIdsByTask.set(task.parent, [])
      childIdsByTask.get(task.parent)!.push(id)
    }
  }

  return { childIdsByTask, rootIds }
}

function computeSubtreeMetadata(
  tasks: Map<string, TaskGraphTask>,
  childIdsByTask: Map<string, string[]>,
  rootIds: string[],
): {
  subtreeIdsByTask: Map<string, string[]>
  aggregateStateByTask: Map<string, TaskState>
  leafProgressByTask: Map<string, { done: number; total: number }>
} {
  const subtreeIdsByTask = new Map<string, string[]>()
  const aggregateStateByTask = new Map<string, TaskState>()
  const leafProgressByTask = new Map<string, { done: number; total: number }>()

  function visit(id: string): void {
    const children = childIdsByTask.get(id) ?? []
    const subtreeIds: string[] = [id]

    for (const childId of children) {
      visit(childId)
      subtreeIds.push(...subtreeIdsByTask.get(childId)!)
    }
    subtreeIdsByTask.set(id, subtreeIds)

    if (children.length === 0) {
      const task = tasks.get(id)!
      aggregateStateByTask.set(id, task.state)
      leafProgressByTask.set(id, { done: task.state === 'done' ? 1 : 0, total: 1 })
    } else {
      let done = 0, total = 0
      const childStates: TaskState[] = []
      for (const childId of children) {
        const cp = leafProgressByTask.get(childId) ?? { done: 0, total: 0 }
        done += cp.done
        total += cp.total
        childStates.push(aggregateStateByTask.get(childId) ?? 'cancelled')
      }
      leafProgressByTask.set(id, { done, total })
      aggregateStateByTask.set(id, computeAggregateState(childStates))
    }
  }

  for (const rootId of rootIds) visit(rootId)

  return { subtreeIdsByTask, aggregateStateByTask, leafProgressByTask }
}

function computeAggregateState(states: TaskState[]): TaskState {
  if (states.every(s => s === 'done' || s === 'cancelled') && states.includes('done')) return 'done'
  if (states.some(s => s === 'running')) return 'running'
  if (states.some(s => s === 'blocked')) return 'blocked'
  if (states.some(s => s === 'ready')) return 'ready'
  return 'cancelled'
}

function orderSiblings(
  siblingIds: string[],
  tasks: Map<string, TaskGraphTask>,
  subtreeIdsByTask: Map<string, string[]>,
  aggregateStateByTask: Map<string, TaskState>,
): string[] {
  const taskToSibling = new Map<string, string>()
  for (const sibId of siblingIds) {
    const subtree = subtreeIdsByTask.get(sibId) ?? [sibId]
    for (const tid of subtree) taskToSibling.set(tid, sibId)
  }

  const edges: [string, string][] = []
  const edgeSet = new Set<string>()

  for (const sibId of siblingIds) {
    const subtree = subtreeIdsByTask.get(sibId) ?? [sibId]
    for (const tid of subtree) {
      const task = tasks.get(tid)
      if (!task) continue
      for (const dep of task.depends) {
        const depSibId = taskToSibling.get(dep)
        if (depSibId && depSibId !== sibId) {
          const key = `${depSibId}->${sibId}`
          if (!edgeSet.has(key)) {
            edgeSet.add(key)
            edges.push([depSibId, sibId])
          }
        }
      }
    }
  }

  const { order } = topoSort(siblingIds, edges, (a, b) => {
    const aw = WORKSET_PRIORITY[tasks.get(a)?.workset ?? 'active']
    const bw = WORKSET_PRIORITY[tasks.get(b)?.workset ?? 'active']
    if (aw !== bw) return aw - bw
    const aHas = tasks.get(a)?.hasChildren ? 0 : 1
    const bHas = tasks.get(b)?.hasChildren ? 0 : 1
    if (aHas !== bHas) return aHas - bHas
    const aState = aggregateStateByTask.get(a) ?? 'cancelled'
    const bState = aggregateStateByTask.get(b) ?? 'cancelled'
    const sp = STATE_PRIORITY[aState] - STATE_PRIORITY[bState]
    if (sp !== 0) return sp
    const tp = (tasks.get(a)?.title ?? a).localeCompare(tasks.get(b)?.title ?? b)
    if (tp !== 0) return tp
    return a.localeCompare(b)
  })
  return order
}

function findSCCCycleEdges(
  tasks: Map<string, TaskGraphTask>,
): Set<string> {
  const index = new Map<string, number>()
  const lowlink = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: string[] = []
  let idx = 0
  /** The first member of the cycle that a task is in. */
  const component = new Map<string, string>()

  function strongConnect(v: string) {
    index.set(v, idx)
    lowlink.set(v, idx)
    idx++
    stack.push(v)
    onStack.add(v)

    for (const w of tasks.get(v)!.depends) {
      if (!index.has(w)) {
        strongConnect(w)
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!))
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, index.get(w)!))
      }
    }

    if (lowlink.get(v) === index.get(v)) {
      let w: string
      do {
        w = stack.pop()!
        onStack.delete(w)
        component.set(w, v)
      } while (w !== v)
    }
  }

  for (const id of tasks.keys()) {
    if (!index.has(id)) strongConnect(id)
  }

  const cycleEdgeIds = new Set<string>()
  for (const [tid, task] of tasks) {
    for (const dep of task.depends) {
      if (dep !== tid && component.get(dep) === component.get(tid)) cycleEdgeIds.add(`${dep}->${tid}`)
    }
  }

  return cycleEdgeIds
}

function computeVisibleSet(
  tasks: Map<string, TaskGraphTask>,
  childIdsByTask: Map<string, string[]>,
  rootIds: string[],
  collapsedTaskIds: Set<string>,
  filters: Set<TaskState>,
): Set<string> {
  const visible = new Set<string>()

  function visit(id: string): boolean {
    const task = tasks.get(id)
    if (!task) return false

    const children = childIdsByTask.get(id) ?? []
    const isCollapsed = collapsedTaskIds.has(id) && task.hasChildren
    const passesFilter = filters.has(task.state)

    let hasVisibleDescendant = false
    if (!isCollapsed) {
      for (const childId of children) {
        if (visit(childId)) hasVisibleDescendant = true
      }
    }

    if (passesFilter || hasVisibleDescendant) {
      visible.add(id)
      return true
    }

    return false
  }

  for (const rootId of rootIds) visit(rootId)
  return visible
}

// Deep rows can pass the shared right edge, so each arc bows past the edge of the widest card.
function computeEdgePath(
  source: LayoutNode,
  target: LayoutNode,
  baseline: number,
  gutter: number,
): string {
  const sx = source.x + source.width
  const sy = source.y + NODE_HEIGHT / 2
  const tx = target.x + target.width
  const ty = target.y + NODE_HEIGHT / 2
  const vertDist = Math.abs(ty - sy)
  const cpx = baseline + Math.min(gutter - 8, ARC_OFFSET + vertDist * 0.08)
  return `M ${sx},${sy} C ${cpx},${sy} ${cpx},${ty} ${tx},${ty}`
}

interface RowLayout {
  sections: LayoutSection[]
  nodes: Map<string, LayoutNode>
  groups: LayoutGroup[]
  visibleOrder: string[]
  visibleChildrenByTask: Map<string, string[]>
  totalHeight: number
  maxVisibleDepth: number
}

type LayoutModel = Omit<TaskGraphModel, 'layout' | 'dependenciesByTask' | 'dependentsByTask'>

type LayoutViewState = { collapsedTaskIds: Set<string>; filters: Set<TaskState> }

function layoutRows(
  model: LayoutModel,
  viewState: LayoutViewState,
  rightEdge: number,
): RowLayout {
  const { tasks, childIdsByTask, rootIds, subtreeIdsByTask, aggregateStateByTask, leafProgressByTask } = model
  const { collapsedTaskIds, filters } = viewState

  const groups: LayoutGroup[] = []
  const nodes = new Map<string, LayoutNode>()
  const visibleOrder: string[] = []
  const visibleChildrenByTask = new Map<string, string[]>()
  const sections: LayoutSection[] = []

  const visibleSet = computeVisibleSet(tasks, childIdsByTask, rootIds, collapsedTaskIds, filters)
  const visibleSiblings = (ids: string[]) =>
    orderSiblings(ids.filter(id => visibleSet.has(id)), tasks, subtreeIdsByTask, aggregateStateByTask)

  /** Returns the lower edge of the last row. */
  function place(id: string, x: number, y: number, depth: number): number {
    visibleOrder.push(id)
    nodes.set(id, { id, x, y, width: Math.max(NODE_WIDTH, rightEdge - x), height: NODE_HEIGHT, depth })

    const childIds = visibleSiblings(childIdsByTask.get(id) ?? [])
    if (childIds.length > 0) visibleChildrenByTask.set(id, childIds)
    let bottom = y + NODE_HEIGHT
    for (const childId of childIds) bottom = place(childId, x + INDENT, bottom + NODE_GAP, depth + 1)

    if (tasks.get(id)!.hasChildren) {
      const lastChild = nodes.get(childIds.at(-1) ?? '')
      groups.push({
        id,
        guideX: x + 8,
        guideY1: y + NODE_HEIGHT,
        guideY2: lastChild ? lastChild.y + NODE_HEIGHT / 2 : y + NODE_HEIGHT,
        childIds,
        progress: leafProgressByTask.get(id)!,
      })
    }
    return bottom
  }

  let rootY = GRAPH_PADDING
  let previousRootWorkset: Workset | null = null
  let previousRootId: string | null = null
  for (const rootId of visibleSiblings(rootIds)) {
    const rootWorkset = tasks.get(rootId)!.workset
    // Not by the shown children: a group keeps its place when it opens.
    const areSingleTasks = previousRootWorkset === rootWorkset && ![previousRootId!, rootId].some(id => tasks.get(id)?.hasChildren)
    if (previousRootId) rootY += areSingleTasks ? NODE_GAP : ROOT_GAP
    const label = WORKSET_SECTION_LABEL[rootWorkset]
    if (label && rootWorkset !== previousRootWorkset) {
      sections.push({
        id: `${rootWorkset}-${sections.length}`,
        workset: rootWorkset,
        label,
        x: GRAPH_PADDING,
        y: rootY,
        width: rightEdge - GRAPH_PADDING,
      })
      rootY += WORKSET_SECTION_HEIGHT
    }
    rootY = place(rootId, GRAPH_PADDING, rootY, 0)
    previousRootWorkset = rootWorkset
    previousRootId = rootId
  }

  const maxVisibleDepth = Math.max(0, ...[...nodes.values()].map(node => node.depth))

  return {
    sections,
    nodes,
    groups,
    visibleOrder,
    visibleChildrenByTask,
    totalHeight: rootY + GRAPH_PADDING,
    maxVisibleDepth,
  }
}

export function computeDisplayLayout(
  model: LayoutModel,
  viewState: LayoutViewState,
  containerWidth = 0,
): GraphLayout {
  const { tasks, cycleEdgeIds } = model

  const rightEdge = Math.max(
    GRAPH_PADDING + NODE_WIDTH,
    containerWidth - GRAPH_PADDING - DEPENDS_GUTTER,
  )

  const { sections, nodes, groups, visibleOrder, visibleChildrenByTask, totalHeight } = layoutRows(model, viewState, rightEdge)

  if (nodes.size === 0) {
    return { sections: [], groups: [], nodes: new Map(), edges: [], visibleOrder: [], visibleChildrenByTask: new Map(), bounds: { width: 0, height: 0 } }
  }

  let globalRight = rightEdge
  for (const node of nodes.values()) {
    globalRight = Math.max(globalRight, node.x + node.width)
  }

  const edges: LayoutEdge[] = []
  const edgeGroups = new Map<string, { edges: { id: string; isCycle: boolean }[]; sourceId: string; targetId: string }>()

  for (const [tid, task] of tasks) {
    for (const dep of task.depends) {
      const sourceAnchor = resolveVisibleAnchor(dep, nodes, tasks)
      const targetAnchor = resolveVisibleAnchor(tid, nodes, tasks)
      if (!sourceAnchor || !targetAnchor || sourceAnchor === targetAnchor) continue

      const key = `${sourceAnchor}->${targetAnchor}`
      const edgeId = `${dep}->${tid}`
      const isCycle = cycleEdgeIds.has(edgeId)

      if (!edgeGroups.has(key)) {
        edgeGroups.set(key, { edges: [], sourceId: sourceAnchor, targetId: targetAnchor })
      }
      edgeGroups.get(key)!.edges.push({ id: edgeId, isCycle })
    }
  }

  for (const [edgeKey, group] of edgeGroups) {
    const sourceNode = nodes.get(group.sourceId)
    const targetNode = nodes.get(group.targetId)
    if (!sourceNode || !targetNode) continue

    const path = computeEdgePath(sourceNode, targetNode, globalRight, DEPENDS_GUTTER)
    const hasCycle = group.edges.some(e => e.isCycle)

    edges.push({
      id: edgeKey,
      sourceId: group.sourceId,
      targetId: group.targetId,
      path,
      isCycle: hasCycle,
      count: group.edges.length,
      originalEdgeIds: group.edges.length > 1 ? group.edges.map(e => e.id) : undefined,
    })
  }

  return {
    sections,
    groups,
    nodes,
    edges,
    visibleOrder,
    visibleChildrenByTask,
    bounds: { width: Math.max(containerWidth, globalRight + DEPENDS_GUTTER + GRAPH_PADDING), height: totalHeight },
  }
}

export function computeGanttLayout(
  model: LayoutModel,
  viewState: LayoutViewState,
  leftWidthOverride?: number,
): GanttLayout {
  const { tasks, childIdsByTask, rootIds, subtreeIdsByTask, aggregateStateByTask, cycleEdgeIds } = model
  const { filters } = viewState

  // `maxVisibleDepth` does not depend on the width, so a first pass gives `leftWidth` for the real
  // one.
  const probe = layoutRows(model, viewState, GRAPH_PADDING + NODE_WIDTH)
  const autoLeftWidth = GRAPH_PADDING + probe.maxVisibleDepth * INDENT + NODE_WIDTH + LEFT_COL_PAD
  const leftWidth = leftWidthOverride != null ? Math.max(autoLeftWidth, leftWidthOverride) : autoLeftWidth

  const { sections, nodes, groups, visibleOrder, visibleChildrenByTask, totalHeight } = layoutRows(model, viewState, leftWidth)

  if (nodes.size === 0) {
    return {
      sections: [], groups: [], nodes: new Map(), edges: [], visibleOrder: [], visibleChildrenByTask: new Map(),
      bounds: { width: 0, height: 0 },
      bars: new Map(), ruler: { ticks: [] }, leftWidth, timeWidth: 0,
    }
  }

  // Collapse does not change the scheduled set, so the bar of a collapsed group keeps its meaning.
  const scheduleVisible = computeVisibleSet(tasks, childIdsByTask, rootIds, new Set(), filters)
  const schedule = computeGanttSchedule({ tasks, subtreeIdsByTask }, scheduleVisible)

  const bars = new Map<string, GanttBar>()
  for (const id of visibleOrder) {
    const entry = schedule.entries.get(id)
    const node = nodes.get(id)
    if (!entry || !node) continue
    bars.set(id, {
      x: entry.start * PX_PER_UNIT,
      width: Math.max(MIN_BAR, entry.duration * PX_PER_UNIT),
      y: node.y,
      state: aggregateStateByTask.get(id) ?? 'ready',
      assumed: entry.assumed,
      critical: entry.critical,
      cycle: entry.cycle,
      isSummary: entry.isSummary,
    })
  }

  // A predecessor that the state filter hides must not come back as an edge of a visible ancestor,
  // whose bar is of its other leaves.
  const scheduledLeaves = new Set([...scheduleVisible].filter(id => tasks.get(id)?.hasChildren === false))
  const hasScheduledLeaf = (id: string): boolean => {
    const task = tasks.get(id)
    if (!task) return false
    if (!task.hasChildren) return scheduledLeaves.has(id)
    return (subtreeIdsByTask.get(id) ?? []).some(x => scheduledLeaves.has(x))
  }

  const edgeGroups = new Map<string, { ids: { id: string; isCycle: boolean }[]; sourceId: string; targetId: string }>()
  for (const [tid, task] of tasks) {
    if (!hasScheduledLeaf(tid)) continue
    for (const dep of task.depends) {
      if (!hasScheduledLeaf(dep)) continue
      const sourceAnchor = resolveVisibleAnchor(dep, nodes, tasks)
      const targetAnchor = resolveVisibleAnchor(tid, nodes, tasks)
      if (!sourceAnchor || !targetAnchor || sourceAnchor === targetAnchor) continue
      if (!bars.has(sourceAnchor) || !bars.has(targetAnchor)) continue

      const key = `${sourceAnchor}->${targetAnchor}`
      const edgeId = `${dep}->${tid}`
      if (!edgeGroups.has(key)) edgeGroups.set(key, { ids: [], sourceId: sourceAnchor, targetId: targetAnchor })
      edgeGroups.get(key)!.ids.push({ id: edgeId, isCycle: cycleEdgeIds.has(edgeId) })
    }
  }

  const edges: LayoutEdge[] = []
  for (const [key, group] of edgeGroups) {
    const src = bars.get(group.sourceId)!
    const tgt = bars.get(group.targetId)!
    const sx = src.x + src.width
    const sy = src.y + NODE_HEIGHT / 2
    const tx = tgt.x
    const ty = tgt.y + NODE_HEIGHT / 2
    // From a cycle, or a group that ends after its target: the curve would run backwards.
    if (sx > tx) continue
    const k = Math.max(MIN_BAR, (tx - sx) / 2)
    edges.push({
      id: key,
      sourceId: group.sourceId,
      targetId: group.targetId,
      path: `M ${sx},${sy} C ${sx + k},${sy} ${tx - k},${ty} ${tx},${ty}`,
      isCycle: group.ids.some(e => e.isCycle),
      count: group.ids.length,
      originalEdgeIds: group.ids.map(e => e.id),
    })
  }

  const ticks: { x: number; label: string }[] = []
  for (let unit = 0; unit <= Math.ceil(schedule.makespan); unit++) {
    ticks.push({ x: unit * PX_PER_UNIT, label: String(unit) })
  }

  return {
    sections,
    groups,
    nodes,
    edges,
    visibleOrder,
    visibleChildrenByTask,
    bounds: { width: leftWidth, height: totalHeight },
    bars,
    ruler: { ticks },
    leftWidth,
    timeWidth: schedule.makespan * PX_PER_UNIT + LEFT_COL_PAD,
  }
}

function resolveVisibleAnchor(
  id: string,
  nodes: Map<string, LayoutNode>,
  tasks: Map<string, TaskGraphTask>,
): string | null {
  let current = id
  const visited = new Set<string>()
  while (current) {
    if (nodes.has(current)) return current
    if (visited.has(current)) return null
    visited.add(current)
    const task = tasks.get(current)
    if (!task?.parent) return null
    current = task.parent
  }
  return null
}

/** A group has no work of its own, so it does not count. */
export function countStates(tasks: Map<string, TaskGraphTask>, worksets: Set<Workset>): Record<TaskState, number> {
  const counts: Record<TaskState, number> = { ready: 0, running: 0, done: 0, blocked: 0, cancelled: 0 }
  for (const { state, workset, hasChildren } of tasks.values()) if (!hasChildren && worksets.has(workset)) counts[state]++
  return counts
}

export function buildTaskGraphModel(raw: RawTaskMap): { model: TaskGraphModel; warnings: string[] } {
  const { tasks, warnings } = normalizeTasks(raw)

  const { childIdsByTask, rootIds } = buildForest(tasks)
  const { subtreeIdsByTask, aggregateStateByTask, leafProgressByTask } = computeSubtreeMetadata(tasks, childIdsByTask, rootIds)

  const dependenciesByTask = new Map<string, string[]>()
  const dependentsByTask = new Map<string, string[]>()
  for (const [id, task] of tasks) {
    dependenciesByTask.set(id, task.depends)
    for (const dep of task.depends) {
      if (!dependentsByTask.has(dep)) dependentsByTask.set(dep, [])
      dependentsByTask.get(dep)!.push(id)
    }
  }

  const cycleEdgeIds = findSCCCycleEdges(tasks)

  const allStates = new Set<TaskState>(['ready', 'running', 'done', 'blocked', 'cancelled'])
  const maps = { tasks, childIdsByTask, rootIds, subtreeIdsByTask, aggregateStateByTask, leafProgressByTask, cycleEdgeIds }
  const layout = computeDisplayLayout(maps, { collapsedTaskIds: new Set(), filters: allStates })

  return { model: { ...maps, layout, dependenciesByTask, dependentsByTask }, warnings }
}
