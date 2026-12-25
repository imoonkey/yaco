import { useState, useCallback, useEffect, useRef, useMemo } from 'react'
import { store } from '../lib/storage'
import { ALL_STATES, ALL_WORKSETS, type TaskState, type TaskGraphModel, type Workset } from './taskGraphModel'
import { type Selection, computeHighlight, searchTasks, EMPTY_HIGHLIGHT } from './taskGraphSelection'
import type { TooltipTarget } from './TaskGraphTooltip'

export type TaskWorkspaceLayout = 'now' | 'stacked' | 'gantt'

const ALL_LAYOUTS: TaskWorkspaceLayout[] = ['now', 'stacked', 'gantt']

export type TaskGraphFilters = {
  states: Set<TaskState>
  worksets: Set<Workset>
}

const DEFAULT_WORKSETS: Workset[] = ['active', 'backlog']

export type TaskGraphInteraction = ReturnType<typeof useTaskGraphInteraction>

type LoadedWorkspace = {
  layout: TaskWorkspaceLayout
  phoneLayout: TaskWorkspaceLayout
  worksets: Set<Workset>
  states: Set<TaskState>
  collapsed: Set<string>
  ganttLeftWidth: number | null
}

function loadWorkspace(project: string): LoadedWorkspace {
  let stored: Record<string, unknown> = {}
  try {
    stored = JSON.parse(localStorage.getItem(`yaco-task-workspace:${project}`) ?? 'null') ?? {}
  } catch { /* The defaults. */ }
  const known = <T,>(all: T[], value: unknown): T[] => Array.isArray(value) ? value.filter(v => all.includes(v)) : []
  const worksets = known(ALL_WORKSETS, stored.worksets)
  const states = known(ALL_STATES, stored.states)
  const width = stored.ganttLeftWidth
  return {
    layout: known(ALL_LAYOUTS, [stored.layout])[0] ?? 'stacked',
    phoneLayout: known(ALL_LAYOUTS, [stored.phoneLayout])[0] ?? 'now',
    worksets: new Set(worksets.length ? worksets : DEFAULT_WORKSETS),
    states: new Set(states.length ? states : ALL_STATES),
    collapsed: new Set(Array.isArray(stored.collapsedTaskIds) ? stored.collapsedTaskIds : []),
    ganttLeftWidth: typeof width === 'number' && width > 0 ? width : null,
  }
}

function withAll<T>(set: Set<T>, values: T[]): Set<T> {
  return values.every(v => set.has(v)) ? set : new Set([...set, ...values])
}

function toggled<T>(set: Set<T>, value: T): Set<T> {
  const next = new Set(set)
  if (!next.delete(value)) next.add(value)
  return next
}

export function useTaskGraphInteraction(
  projectName: string,
  graph: TaskGraphModel | null,
  isMobile: boolean,
  selection: Selection,
  setSelection: (id: Selection) => void,
) {
  const [initial] = useState(() => loadWorkspace(projectName))
  const [layouts, setLayouts] = useState({ layout: initial.layout, phoneLayout: initial.phoneLayout })
  const layoutKey = isMobile ? 'phoneLayout' : 'layout'
  const setLayout = useCallback((next: TaskWorkspaceLayout) => setLayouts(prev => ({ ...prev, [layoutKey]: next })), [layoutKey])
  const [stateFilters, setStateFilters] = useState<Set<TaskState>>(initial.states)
  const [worksets, setWorksets] = useState<Set<Workset>>(initial.worksets)
  const [searchQuery, setSearchQuery] = useState('')
  const [ganttLeftWidth, setGanttLeftWidth] = useState<number | null>(initial.ganttLeftWidth)

  const filters = useMemo<TaskGraphFilters>(() => ({ states: stateFilters, worksets }), [stateFilters, worksets])

  const [collapsedTaskIds, setCollapsedTaskIds] = useState<Set<string>>(initial.collapsed)

  useEffect(() => {
    store(`yaco-task-workspace:${projectName}`, JSON.stringify({
      ...layouts,
      worksets: [...worksets],
      states: [...stateFilters],
      collapsedTaskIds: [...collapsedTaskIds],
      ganttLeftWidth,
    }))
  }, [projectName, layouts, worksets, stateFilters, collapsedTaskIds, ganttLeftWidth])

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

  const handleToggleCollapse = useCallback((taskId: string) => {
    clearTooltip()
    if (!collapsedTaskIds.has(taskId) && selection && graph?.subtreeIdsByTask.get(taskId)?.includes(selection)) setSelection(taskId)
    setCollapsedTaskIds(toggled(collapsedTaskIds, taskId))
  }, [collapsedTaskIds, selection, setSelection, graph, clearTooltip])

  const handleCollapseAll = useCallback(() => {
    if (!graph) return
    clearTooltip()
    setCollapsedTaskIds(new Set([...graph.tasks.values()].filter(task => task.hasChildren).map(task => task.id)))
    const selected = selection && graph.tasks.get(selection)
    if (selected && selected.parent && !selected.hasChildren) setSelection(selected.parent)
  }, [graph, selection, setSelection, clearTooltip])

  const handleExpandAll = useCallback(() => {
    clearTooltip()
    setCollapsedTaskIds(new Set())
  }, [clearTooltip])

  const { allCollapsed, allExpanded } = useMemo(() => {
    const groups = [...(graph?.tasks.values() ?? [])].filter(task => task.hasChildren)
    const collapsed = groups.filter(task => collapsedTaskIds.has(task.id))
    return { allCollapsed: groups.length > 0 && collapsed.length === groups.length, allExpanded: collapsed.length === 0 }
  }, [graph, collapsedTaskIds])

  const searchMatchList = useMemo(() => (graph ? searchTasks(searchQuery, graph) : []), [graph, searchQuery])
  const searchMatchIds = useMemo(() => new Set(searchMatchList), [searchMatchList])

  const highlight = useMemo(() => (graph ? computeHighlight(selection, graph) : EMPTY_HIGHLIGHT), [graph, selection])

  const handleSelectTask = useCallback((id: string) => {
    clearTooltip()
    setSelection(id)
  }, [setSelection, clearTooltip])

  const handleClearSelection = useCallback(() => {
    clearTooltip()
    setSelection(null)
  }, [setSelection, clearTooltip])

  const handleToggleFilter = useCallback((state: TaskState) => setStateFilters(prev => toggled(prev, state)), [])
  // TaskGraphScreen clears a selection that this hides: it knows the layout.
  const handleToggleWorkset = useCallback((workset: Workset) => setWorksets(prev => toggled(prev, workset)), [])

  const pendingPanRef = useRef<string | null>(null)
  const clearPendingPan = useCallback(() => { pendingPanRef.current = null }, [])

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

  /** Matches in a hidden workset count only when there are no others. */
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
    layout: layouts[layoutKey],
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
    clearTooltip,
    pendingPanRef,
    clearPendingPan,
  }
}
