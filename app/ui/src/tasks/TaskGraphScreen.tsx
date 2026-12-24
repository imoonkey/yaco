import { flushSync } from 'react-dom'
import { useState, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useMemo, type Ref } from 'react'
import { createFile, saveFileContent } from '../hooks/useApi'
import { TASKS_FILE_PATH, useTaskGraph } from '../hooks/useTaskGraph'
import { useIsMobile, useIsWideViewport } from '../hooks/useIsMobile'
import { computeDisplayLayout, computeGanttLayout, type GanttLayout, type GraphLayout, type TaskGraphModel } from './taskGraphModel'
import { TaskGraphTooltip } from './TaskGraphTooltip'
import { TaskGraphCanvas } from './TaskGraphCanvas'
import { TaskGanttCanvas } from './TaskGanttCanvas'
import { TaskGraphToolbar } from './TaskGraphToolbar'
import { TaskGraphStatusPane } from './TaskGraphStatusPane'
import { useTaskGraphInteraction } from './useTaskGraphInteraction'
import { useTaskGraphKeyboard } from './useTaskGraphKeyboard'
import { keepTaskPlace, taskPlace } from './taskPlaces'
import { rowWindow, scrollStep } from './rowWindow'
import { viewShift } from './viewShift'
import { computeLinkedTaskIds, EMPTY_HIGHLIGHT, type Selection } from './taskGraphSelection'
import type { AttentionTaskIds } from '../hooks/useAttention'

const EMPTY_ATTENTION_TASK_IDS: AttentionTaskIds = { blocked: new Set(), done: new Set() }

/** `navigate` selects a task, shows it when it is hidden, and scrolls to it. */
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
  activeSession?: string | null
  attentionTaskIds?: AttentionTaskIds
}

export function TaskGraphScreen({ ref, projectName, onOpenTasksFile, selection, onSelectTask, onOpenTask, onCloseTask, openTaskId, activeSession, attentionTaskIds = EMPTY_ATTENTION_TASK_IDS }: TaskGraphScreenProps) {
  const { status, graph, error, warnings, hint, refresh } = useTaskGraph(projectName)
  const isMobile = useIsMobile()
  // Gantt needs real horizontal room; gate it on viewport width (not platform) so
  // a landscape phone qualifies but a portrait one does not.
  const ganttCapable = useIsWideViewport()
  const containerRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const resizeObserverRef = useRef<ResizeObserver | null>(null)
  const [containerWidth, setContainerWidth] = useState(0)
  const [containerHeight, setContainerHeight] = useState(0)
  const [step, setStep] = useState(0)

  // Track the scroll-container size, for the rows in the view and for width-driven layout (clientWidth excludes the
  // vertical scrollbar, so the SVG fits exactly and never adds a horizontal scrollbar).
  // A callback ref binds the observer whenever the scroll container mounts — including
  // the loading→ready transition, which a mount-time effect would miss (the div does
  // not exist while the loading pane is shown, leaving containerWidth stuck at 0).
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

  // Compute display layout from graph + interaction view state.
  // The workset filter is applied to the rendered set here: tasks whose workset is
  // disabled (archive by default) are dropped before layout, so they never render.
  // Gantt is desktop-only; mobile always falls back to the stacked layout.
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

  const graphHeight = displayLayout?.bounds.height ?? 0
  const rows = useMemo(() => rowWindow(step, containerHeight, graphHeight), [step, containerHeight, graphHeight])

  // Tasks linked to the active terminal session get a distinct highlight on their
  // visible nodes. Independent of selection/search/dependency state and adds no edge.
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

  // A filter or a collapse that hides the selected task clears the selection, and with it
  // the detail panel. An update of the tasks does not while the panel is open: the reader
  // keeps the task that an agent moved out of the filter. A task that is gone clears it always.
  const { filters, collapsedTaskIds } = ix
  useEffect(() => {
    const { layout } = shownRef.current
    if (selection && layout && !layout.nodes.has(selection)) onSelectTask(null)
  }, [filters, collapsedTaskIds, selection, onSelectTask])
  const isSelectionLost = !!selection && !!graph && !!displayLayout
    && !(openTaskId ? graph.tasks : displayLayout.nodes).has(selection)
  useEffect(() => { if (isSelectionLost) onSelectTask(null) }, [isSelectionLost, onSelectTask])
  const highlight = selection && displayLayout?.nodes.has(selection) ? ix.highlight : EMPTY_HIGHLIGHT

  // Scroll the pending navigate target to the vertical center. This runs after each
  // render: a target that was visible already does not change the layout.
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

  useTaskGraphKeyboard(graph, displayLayout, selection, ix.collapsedTaskIds, ix, handleTaskClick)

  const handleTaskDoubleClick = useCallback((id: string) => {
    selectGraphTask(id)
    onOpenTask?.(id)
  }, [selectGraphTask, onOpenTask])

  // Create tasks file handler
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

  // --- Status panes ---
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

  // --- Main render ---
  return (
    <div className="flex flex-col h-full">
      <TaskGraphToolbar
        layout={ix.layout}
        stateFilters={ix.filters.states}
        worksets={ix.filters.worksets}
        searchQuery={ix.searchQuery}
        searchMatchCount={ix.searchMatchIds.size}
        allCollapsed={ix.allCollapsed}
        allExpanded={ix.allExpanded}
        onSetLayout={ix.setLayout}
        onToggleState={ix.handleToggleFilter}
        onToggleWorkset={ix.handleToggleWorkset}
        onSearchChange={ix.setSearchQuery}
        onSearchSubmit={() => ix.handleSearchSubmit(displayLayout.visibleOrder)}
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
              containerRef={scrollRef}
            />
          )}
        </div>
      </div>
    </div>
  )
}
