import { flushSync } from 'react-dom'
import { useState, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useMemo, useSyncExternalStore, type Ref } from 'react'
import { toast } from 'sonner'
import { createFile, saveFileContent } from '../hooks/useApi'
import { TASKS_FILE_PATH, useTaskGraph } from '../hooks/useTaskGraph'
import { useIsMobile, useIsWideViewport } from '../hooks/useIsMobile'
import { computeDisplayLayout, computeGanttLayout, countStates, type GanttLayout, type GraphLayout, type TaskGraphModel } from './taskGraphModel'
import { TaskGraphTooltip } from './TaskGraphTooltip'
import { TaskGraphCanvas } from './TaskGraphCanvas'
import { TaskGanttCanvas } from './TaskGanttCanvas'
import { TaskNowList } from './TaskNowList'
import { nowRows } from './nowRows'
import { TaskGraphToolbar } from './TaskGraphToolbar'
import { TaskGraphStatusPane } from './TaskGraphStatusPane'
import { useTaskGraphInteraction } from './useTaskGraphInteraction'
import { useTaskGraphKeyboard } from './useTaskGraphKeyboard'
import { keepTaskPlace, subscribeWantedTask, taskPlace, wantedTask, wantTask } from './taskPlaces'
import { rowWindow, scrollStep } from './rowWindow'
import { viewShift } from './viewShift'
import { computeLinkedTaskIds, EMPTY_HIGHLIGHT, type Selection } from './taskGraphSelection'
import type { AttentionTaskIds } from '../hooks/useAttention'
import type { AgentLooks } from './agentLook'

const EMPTY_ATTENTION_TASK_IDS: AttentionTaskIds = { blocked: new Set(), done: new Set() }

export type TaskGraphHandle = { navigate: (id: string) => void }

type TaskGraphScreenProps = {
  projectName: string
  onOpenTasksFile?: () => void
  ref?: Ref<TaskGraphHandle>
  selection: Selection
  onSelectTask: (id: Selection) => void
  onOpenTask?: (id: string) => void
  onCloseTask?: (id: string) => void
  openTaskId?: string | null
  /** The details have their own reader of the tasks. */
  onRefreshTasks?: () => Promise<void>
  activeSession?: string | null
  agentLooks: AgentLooks
  attentionTaskIds?: AttentionTaskIds
}

export function TaskGraphScreen({ ref, projectName, onOpenTasksFile, selection, onSelectTask, onOpenTask, onCloseTask, openTaskId, onRefreshTasks, activeSession, agentLooks, attentionTaskIds = EMPTY_ATTENTION_TASK_IDS }: TaskGraphScreenProps) {
  const { status, graph, error, warnings, hint, refresh } = useTaskGraph(projectName)
  const isMobile = useIsMobile()
  const ganttCapable = useIsWideViewport()
  const containerRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const resizeObserverRef = useRef<ResizeObserver | null>(null)
  const [containerWidth, setContainerWidth] = useState(0)
  const [containerHeight, setContainerHeight] = useState(0)
  const [step, setStep] = useState(0)

  // A callback ref, because the element mounts only after the loading pane. `clientWidth` is
  // without the scrollbar, so the SVG never adds a horizontal one.
  const attachScrollRef = useCallback((el: HTMLDivElement | null) => {
    scrollRef.current = el
    resizeObserverRef.current?.disconnect()
    resizeObserverRef.current = null
    if (!el) return
    const measure = () => {
      setContainerWidth(el.clientWidth)
      setContainerHeight(el.clientHeight)
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    resizeObserverRef.current = ro
    measure()
    el.scrollTop = taskPlace(projectName).scrollTop
    setStep(scrollStep(el.scrollTop))
  }, [projectName])

  const ix = useTaskGraphInteraction(projectName, graph, isMobile, selection, onSelectTask)
  const { handleNavigate, handleSelectTask: selectGraphTask } = ix
  useImperativeHandle(ref, () => ({ navigate: handleNavigate }), [handleNavigate])

  const isNow = ix.layout === 'now'
  const isGantt = ix.layout === 'gantt' && ganttCapable
  const displayLayout = useMemo(() => {
    if (!graph) return null
    const worksets = ix.filters.worksets
    const visibleTasks = new Map([...graph.tasks].filter(([, t]) => worksets.has(t.workset)))
    const model = { ...graph, tasks: visibleTasks }
    const viewState = { collapsedTaskIds: ix.collapsedTaskIds, filters: ix.filters.states }
    if (isGantt) {
      return computeGanttLayout(model, viewState, ix.ganttLeftWidth ?? undefined)
    }
    return computeDisplayLayout(model, viewState, containerWidth)
  }, [graph, ix.collapsedTaskIds, ix.filters, isGantt, containerWidth, ix.ganttLeftWidth])

  const stateCounts = useMemo(() => countStates(graph?.tasks ?? new Map(), ix.filters.worksets), [graph, ix.filters.worksets])

  const nowGroups = useMemo(() => {
    if (!isNow || !graph) return null
    const groups = nowRows(graph, agentLooks)
    if (!ix.searchQuery.trim()) return groups
    return new Map([...groups].map(([group, rows]) => [group, rows.filter(({ task }) => ix.searchMatchIds.has(task.id))]))
  }, [isNow, graph, agentLooks, ix.searchQuery, ix.searchMatchIds])
  const nowTaskIds = nowGroups && [...nowGroups.values()].flat().map(({ task }) => task.id)

  const graphHeight = displayLayout?.bounds.height ?? 0
  const rows = useMemo(() => rowWindow(step, containerHeight, graphHeight), [step, containerHeight, graphHeight])

  const linkedTaskIds = useMemo(
    () => computeLinkedTaskIds(graph?.tasks ?? new Map(), activeSession),
    [graph, activeSession],
  )

  // An update of the tasks keeps the rows on screen where they are. At the top the view
  // stays at the top.
  const shownRef = useRef<{ graph: TaskGraphModel | null; layout: GraphLayout | null }>({ graph: null, layout: null })
  useLayoutEffect(() => {
    const shown = shownRef.current
    shownRef.current = { graph, layout: displayLayout }
    const el = scrollRef.current
    // The kept position, because the browser already limits `el.scrollTop` to a shorter graph.
    const top = taskPlace(projectName).scrollTop
    if (!el || !shown.layout || !displayLayout || shown.graph === graph || top === 0) return
    const shift = viewShift(shown.layout.nodes, displayLayout.nodes, top, top + el.clientHeight)
    if (shift === 0) return
    el.scrollTop = top + shift
    setStep(scrollStep(el.scrollTop))
  }, [projectName, graph, displayLayout])

  // An update of the tasks does not clear it while the panel is open: the reader keeps a task that
  // an agent moved out of the filter.
  const { filters, collapsedTaskIds } = ix
  useEffect(() => {
    if (isNow) return
    const { layout } = shownRef.current
    if (selection && layout && !layout.nodes.has(selection)) onSelectTask(null)
  }, [isNow, filters, collapsedTaskIds, selection, onSelectTask])
  const isSelectionLost = !!selection && !!graph && !!displayLayout
    && !(openTaskId ? graph.tasks : displayLayout.nodes).has(selection)
  useEffect(() => { if (isSelectionLost) onSelectTask(null) }, [isSelectionLost, onSelectTask])
  const highlight = selection && displayLayout?.nodes.has(selection) ? ix.highlight : EMPTY_HIGHLIGHT

  // The graph on screen can lack a new task: only an answer to a later request says that it is gone.
  const [askedFor, setAskedFor] = useState<{ id: string } | null>(null)
  const wanted = useSyncExternalStore(subscribeWantedTask, () => wantedTask(projectName))
  useEffect(() => {
    if (!wanted || !graph) return
    if (graph.tasks.has(wanted.id)) {
      handleNavigate(wanted.id)
      onOpenTask?.(wanted.id)
    } else if (askedFor !== wanted) {
      let isOld = false
      void Promise.all([refresh(), onRefreshTasks?.()]).then(() => { if (!isOld) setAskedFor(wanted) })
      return () => { isOld = true }
    } else if (error) return
    else toast(`Cannot find the task ${wanted.id}`)
    wantTask(projectName, null)
  }, [wanted, graph, askedFor, error, refresh, onRefreshTasks, projectName, handleNavigate, onOpenTask])

  // After each render: a target that was visible already does not change the layout.
  const { pendingPanRef, clearPendingPan } = ix
  useEffect(() => {
    const id = pendingPanRef.current
    if (!id || !displayLayout) return
    const node = displayLayout.nodes.get(id)
    if (node) {
      clearPendingPan()
      const el = scrollRef.current
      el?.scrollTo({ top: node.y + node.height / 2 - el.clientHeight / 2, behavior: 'smooth' })
    }
  })

  const handleTaskClick = useCallback((id: string) => {
    const wasSelected = selection === id
    selectGraphTask(id)
    if (openTaskId === id) {
      onCloseTask?.(id)
      return
    }
    if (wasSelected) onOpenTask?.(id)
  }, [selection, selectGraphTask, openTaskId, onCloseTask, onOpenTask])

  useTaskGraphKeyboard(graph, isNow ? null : displayLayout, selection, ix.collapsedTaskIds, ix, handleTaskClick)

  const handleTaskDoubleClick = useCallback((id: string) => {
    selectGraphTask(id)
    onOpenTask?.(id)
  }, [selectGraphTask, onOpenTask])

  const [creating, setCreating] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const handleCreateTasksFile = useCallback(async () => {
    if (creating) return
    setCreating(true)
    setActionError(null)
    try {
      await createFile(projectName, TASKS_FILE_PATH)
      await saveFileContent(projectName, TASKS_FILE_PATH, '{}\n')
      refresh()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create tasks.json'
      if (message.startsWith('409')) {
        refresh()
      } else {
        setActionError(message)
      }
    } finally {
      setCreating(false)
    }
  }, [creating, projectName, refresh])

  if (status === 'loading') {
    return <TaskGraphStatusPane status="loading" />
  }

  if (status === 'missing') {
    return (
      <TaskGraphStatusPane
        status="missing"
        creating={creating}
        actionError={actionError}
        onOpenTasksFile={onOpenTasksFile}
        onCreateTasksFile={() => { void handleCreateTasksFile() }}
      />
    )
  }

  if (status === 'error' || !graph || !displayLayout) {
    return (
      <TaskGraphStatusPane
        status="error"
        error={error}
        onOpenTasksFile={onOpenTasksFile}
        onRetry={refresh}
      />
    )
  }

  if (graph.tasks.size === 0) {
    return <TaskGraphStatusPane status="empty" hint={hint} />
  }

  return (
    <div className="flex flex-col h-full">
      <TaskGraphToolbar
        layout={ix.layout}
        stateCounts={stateCounts}
        stateFilters={ix.filters.states}
        worksets={ix.filters.worksets}
        searchQuery={ix.searchQuery}
        searchMatchCount={nowTaskIds ? new Set(nowTaskIds).size : ix.searchMatchIds.size}
        allCollapsed={ix.allCollapsed}
        allExpanded={ix.allExpanded}
        onSetLayout={(next) => {
          ix.setLayout(next)
          // The folds and the filters of the graph can hide a task that Now shows.
          if (isNow && next !== 'now' && openTaskId) handleNavigate(openTaskId)
        }}
        onToggleState={ix.handleToggleFilter}
        onToggleWorkset={ix.handleToggleWorkset}
        onSearchChange={ix.setSearchQuery}
        onSearchSubmit={() => {
          if (!nowTaskIds) ix.handleSearchSubmit(displayLayout.visibleOrder)
          else if (nowTaskIds[0]) handleTaskDoubleClick(nowTaskIds[0])
        }}
        onCollapseAll={ix.handleCollapseAll}
        onExpandAll={ix.handleExpandAll}
      />

      {error && (
        <div role="alert" className="px-3 py-1 text-ui-sm" style={{ backgroundColor: 'color-mix(in srgb, var(--sol-red) 13%, transparent)', color: 'var(--sol-red)' }}>
          These tasks are not up to date: {error.message}
        </div>
      )}

      {warnings.length > 0 && (
        <div className="px-3 py-1 text-ui-sm" title={warnings.join('\n')} style={{ backgroundColor: 'color-mix(in srgb, var(--sol-yellow) 13%, transparent)', color: 'var(--sol-yellow)' }}>
          {warnings.length} warning{warnings.length > 1 ? 's' : ''}: {warnings[0]}
          {warnings.length > 1 && ` (+${warnings.length - 1} more)`}
        </div>
      )}

      <div className="flex flex-1 overflow-hidden">
        {nowGroups ? (
          <div className="flex-1 min-w-0">
            <TaskNowList projectName={projectName} graph={graph} groups={nowGroups} isSearching={!!ix.searchQuery.trim()} openTaskId={openTaskId} onOpen={handleTaskDoubleClick} />
          </div>
        ) : (
        <div ref={containerRef} className="relative flex-1 overflow-hidden">
          <div
            ref={attachScrollRef}
            className="absolute inset-0 overflow-y-scroll overflow-x-auto"
            onScroll={(e) => {
              ix.clearTooltip()
              if (e.target !== e.currentTarget) return
              const { scrollTop } = e.currentTarget
              keepTaskPlace(projectName, { scrollTop })
              // In the same frame, or a jump of the scrollbar shows an empty graph first.
              if (scrollStep(scrollTop) !== step) flushSync(() => setStep(scrollStep(scrollTop)))
            }}
            onClick={ix.handleClearSelection}
          >
            {displayLayout.nodes.size === 0 && (
              <div className="flex h-full items-center justify-center text-ui-md" style={{ color: 'var(--sol-text)' }}>
                No tasks match the filters
              </div>
            )}
            {isGantt ? (
              <TaskGanttCanvas
                graph={graph}
                rows={rows}
                layout={displayLayout as GanttLayout}
                searchMatchIds={ix.searchMatchIds}
                linkedTaskIds={linkedTaskIds}
                agentLooks={agentLooks}
                attentionTaskIds={attentionTaskIds}
                highlight={highlight}
                selection={selection}
                collapsedTaskIds={ix.collapsedTaskIds}
                onSelectTask={handleTaskClick}
                onOpenTask={handleTaskDoubleClick}
                onClearSelection={ix.handleClearSelection}
                onToggleCollapse={ix.handleToggleCollapse}
                onPointerEnter={ix.handlePointerEnter}
                onPointerLeave={ix.handlePointerLeave}
                onResizeLeftWidth={ix.setGanttLeftWidth}
              />
            ) : (
              <TaskGraphCanvas
                graph={graph}
                rows={rows}
                layout={displayLayout}
                searchMatchIds={ix.searchMatchIds}
                linkedTaskIds={linkedTaskIds}
                agentLooks={agentLooks}
                attentionTaskIds={attentionTaskIds}
                highlight={highlight}
                selection={selection}
                collapsedTaskIds={ix.collapsedTaskIds}
                onSelectTask={handleTaskClick}
                onOpenTask={handleTaskDoubleClick}
                onClearSelection={ix.handleClearSelection}
                onToggleCollapse={ix.handleToggleCollapse}
                onPointerEnter={ix.handlePointerEnter}
                onPointerLeave={ix.handlePointerLeave}
              />
            )}
          </div>

          {ix.tooltipTarget && (
            <TaskGraphTooltip
              target={ix.tooltipTarget}
              graph={graph}
              agentLooks={agentLooks}
              containerRef={scrollRef}
            />
          )}
        </div>
        )}
      </div>
    </div>
  )
}
