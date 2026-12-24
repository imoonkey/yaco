import { useState, useCallback, useEffect, useRef, useMemo } from 'react'
import { store } from '../lib/storage'
import type { TaskState, TaskGraphModel } from './taskGraphModel'
import { type Selection, computeHighlight, searchTasks, EMPTY_HIGHLIGHT } from './taskGraphSelection'
import type { TooltipTarget } from './TaskGraphTooltip'

export type TaskWorkspaceLayout = 'stacked' | 'gantt'
export type Workset = 'active' | 'backlog' | 'archive'

const ALL_LAYOUTS: TaskWorkspaceLayout[] = ['stacked', 'gantt']

export type TaskGraphFilters = {
  states: Set<TaskState>
  worksets: Set<Workset>
}

const ALL_STATES: TaskState[] = ['ready', 'running', 'done', 'blocked', 'cancelled']
const ALL_WORKSETS: Workset[] = ['active', 'backlog', 'archive']
const DEFAULT_WORKSETS: Workset[] = ['active', 'backlog']

export type TaskGraphInteraction = ReturnType<typeof useTaskGraphInteraction>

// Persisted workspace state (new key). Unknown/stale layout resolves to stacked.
type LoadedWorkspace = {
  layout: TaskWorkspaceLayout
  worksets: Set<Workset>
  states: Set<TaskState>
  collapsed: Set<string>
  ganttLeftWidth: number | null
}

function loadWorkspace(project: string): LoadedWorkspace {
  const base: LoadedWorkspace = {
    layout: 'stacked',
    worksets: new Set(DEFAULT_WORKSETS),
    states: new Set(ALL_STATES),
    collapsed: new Set(),
    ganttLeftWidth: null,
  }
  try {
    const stored = localStorage.getItem(`yaco-task-workspace:${project}`)
    if (!stored) return base
    const p = JSON.parse(stored)
    const worksets = Array.isArray(p.worksets) ? p.worksets.filter((w: unknown): w is Workset => ALL_WORKSETS.includes(w as Workset)) : []
    const states = Array.isArray(p.states) ? p.states.filter((s: unknown): s is TaskState => ALL_STATES.includes(s as TaskState)) : []
    return {
      // Unknown/stale persisted layout resolves to stacked.
      layout: ALL_LAYOUTS.includes(p.layout) ? p.layout : 'stacked',
      worksets: worksets.length ? new Set(worksets) : new Set(DEFAULT_WORKSETS),
      states: states.length ? new Set(states) : new Set(ALL_STATES),
      collapsed: Array.isArray(p.collapsedTaskIds) ? new Set(p.collapsedTaskIds) : new Set(),
      ganttLeftWidth: typeof p.ganttLeftWidth === 'number' && p.ganttLeftWidth > 0 ? p.ganttLeftWidth : null,
    }
  } catch {
    return base
  }
}

/** `set` with `values`; the same object when it has them all. */
function withAll<T>(set: Set<T>, values: T[]): Set<T> {
  return values.every(v => set.has(v)) ? set : new Set([...set, ...values])
}

export function useTaskGraphInteraction(
  projectName: string,
  graph: TaskGraphModel | null,
  isMobile: boolean,
  selection: Selection,
  setSelection: (id: Selection) => void,
) {
  const [initial] = useState(() => loadWorkspace(projectName))
  const [layout, setLayout] = useState<TaskWorkspaceLayout>(initial.layout)
  const [stateFilters, setStateFilters] = useState<Set<TaskState>>(initial.states)
  const [worksets, setWorksets] = useState<Set<Workset>>(initial.worksets)
  const [searchQuery, setSearchQuery] = useState('')
  const [ganttLeftWidth, setGanttLeftWidth] = useState<number | null>(initial.ganttLeftWidth)

  const filters = useMemo<TaskGraphFilters>(() => ({ states: stateFilters, worksets }), [stateFilters, worksets])

  const clickConsumed = useRef(false)

  // --- Collapse state ---
  const [collapsedTaskIds, setCollapsedTaskIds] = useState<Set<string>>(initial.collapsed)

  // Persist workspace state under the new key
  useEffect(() => {
    store(`yaco-task-workspace:${projectName}`, JSON.stringify({
      layout,
      worksets: [...worksets],
      states: [...stateFilters],
      collapsedTaskIds: [...collapsedTaskIds],
      ganttLeftWidth,
    }))
  }, [projectName, layout, worksets, stateFilters, collapsedTaskIds, ganttLeftWidth])

  // --- Tooltip state ---
  const [tooltipTarget, setTooltipTarget] = useState<TooltipTarget | null>(null)
  const tooltipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearTooltip = useCallback(() => {
    if (tooltipTimerRef.current) {
      clearTimeout(tooltipTimerRef.current)
      tooltipTimerRef.current = null
    }
    setTooltipTarget(null)
  }, [])

  const handlePointerEnter = useCallback((target: TooltipTarget) => {
    if (tooltipTimerRef.current) clearTimeout(tooltipTimerRef.current)
    tooltipTimerRef.current = setTimeout(() => {
      setTooltipTarget(target)
    }, isMobile ? 500 : 400)
  }, [isMobile])

  const handlePointerLeave = useCallback(() => {
    clearTooltip()
  }, [clearTooltip])

  // --- Collapse handlers ---
  const handleToggleCollapse = useCallback((taskId: string) => {
    clickConsumed.current = true
    queueMicrotask(() => { clickConsumed.current = false })
    clearTooltip()
    const next = new Set(collapsedTaskIds)
    if (!next.delete(taskId)) {
      next.add(taskId)
      if (selection && graph?.subtreeIdsByTask.get(taskId)?.includes(selection)) setSelection(taskId)
    }
    setCollapsedTaskIds(next)
  }, [collapsedTaskIds, selection, setSelection, graph, clearTooltip])

  const handleCollapseAll = useCallback(() => {
    if (!graph) return
    clearTooltip()
    const expandable = new Set<string>()
    for (const [id, task] of graph.tasks) {
      if (task.hasChildren) expandable.add(id)
    }
    setCollapsedTaskIds(expandable)
    if (selection) {
      let current = selection
      while (current) {
        const task = graph.tasks.get(current)
        if (!task?.parent) break
        if (expandable.has(current) || !expandable.has(task.parent)) break
        current = task.parent
      }
      if (current !== selection) setSelection(current)
    }
  }, [graph, selection, setSelection, clearTooltip])

  const handleExpandAll = useCallback(() => {
    clearTooltip()
    setCollapsedTaskIds(new Set())
  }, [clearTooltip])

  // Collapse toolbar state
  const { allCollapsed, allExpanded } = useMemo(() => {
    const groups = [...(graph?.tasks.values() ?? [])].filter(task => task.hasChildren)
    const collapsed = groups.filter(task => collapsedTaskIds.has(task.id))
    return { allCollapsed: groups.length > 0 && collapsed.length === groups.length, allExpanded: collapsed.length === 0 }
  }, [graph, collapsedTaskIds])

  // --- Search ---
  const searchMatchList = useMemo(() => (graph ? searchTasks(searchQuery, graph) : []), [graph, searchQuery])
  const searchMatchIds = useMemo(() => new Set(searchMatchList), [searchMatchList])

  // --- Highlight ---
  const highlight = useMemo(() => {
    if (!graph || !selection) return EMPTY_HIGHLIGHT
    return computeHighlight(selection, graph)
  }, [graph, selection])

  // --- Selection handlers ---
  const handleSelectTask = useCallback((id: string) => {
    clickConsumed.current = true
    queueMicrotask(() => { clickConsumed.current = false })
    clearTooltip()
    setSelection(id)
  }, [setSelection, clearTooltip])

  const handleClearSelection = useCallback(() => {
    if (clickConsumed.current) return
    clearTooltip()
    setSelection(null)
  }, [setSelection, clearTooltip])

  const handleToggleFilter = useCallback((state: TaskState) => {
    setStateFilters(prev => {
      const next = new Set(prev)
      if (next.has(state)) next.delete(state)
      else next.add(state)
      return next
    })
  }, [])

  const handleToggleWorkset = useCallback((workset: Workset) => {
    setWorksets(prev => {
      const next = new Set(prev)
      if (next.has(workset)) next.delete(workset)
      else next.add(workset)
      return next
    })
    // Selection that becomes hidden by this change is cleared centrally where the
    // rendered layout is known (TaskGraphScreen), so any filter is covered.
  }, [])

  // --- Navigate to node ---
  const pendingPanRef = useRef<string | null>(null)
  const clearPendingPan = useCallback(() => { pendingPanRef.current = null }, [])

  /** Select a task and scroll to it. Opens the groups above it and sets the filters that hide it. */
  const handleNavigate = useCallback((id: string) => {
    const task = graph?.tasks.get(id)
    if (!graph || !task) return
    const chain = [task]
    for (let up = task.parent; up; up = chain.at(-1)!.parent) {
      const ancestor = graph.tasks.get(up)
      if (!ancestor || chain.includes(ancestor)) break
      chain.push(ancestor)
    }
    const above = new Set(chain.slice(1).map(t => t.id))
    setCollapsedTaskIds(prev => ([...above].some(a => prev.has(a)) ? new Set([...prev].filter(c => !above.has(c))) : prev))
    setWorksets(prev => withAll(prev, chain.map(t => t.workset)))
    setStateFilters(prev => withAll(prev, [task.state]))
    setSelection(id)
    pendingPanRef.current = id
  }, [graph, setSelection])

  /** Go to the next match. Matches in a hidden workset count only when there are no others. */
  const handleSearchSubmit = useCallback((visibleOrder: string[]) => {
    const inWorksets = searchMatchList.filter(id => worksets.has(graph!.tasks.get(id)!.workset))
    const matches = inWorksets.length > 0 ? inWorksets : searchMatchList
    if (matches.length === 0) return
    const position = new Map(visibleOrder.map((id, i) => [id, i]))
    const at = (id: string) => position.get(id) ?? visibleOrder.length
    const ordered = [...matches].sort((a, b) => at(a) - at(b))
    handleNavigate(ordered[(selection ? ordered.indexOf(selection) + 1 : 0) % ordered.length]!)
  }, [graph, searchMatchList, worksets, selection, handleNavigate])

  return {
    setSelection,
    layout,
    setLayout,
    ganttLeftWidth,
    setGanttLeftWidth,
    filters,
    searchQuery,
    setSearchQuery,
    searchMatchIds,
    collapsedTaskIds,
    highlight,
    tooltipTarget,
    allCollapsed,
    allExpanded,

    handleSelectTask,
    handleClearSelection,
    handleToggleFilter,
    handleToggleWorkset,
    handleToggleCollapse,
    handleCollapseAll,
    handleExpandAll,
    handleNavigate,
    handleSearchSubmit,
    handlePointerEnter,
    handlePointerLeave,
    clearTooltip,
    pendingPanRef,
    clearPendingPan,
  }
}
