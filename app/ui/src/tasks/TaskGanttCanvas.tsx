import { memo, useCallback, useState } from 'react'
import type { GanttLayout, TaskGraphModel } from './taskGraphModel'
import type { HighlightModel, Selection } from './taskGraphSelection'
import type { TooltipTarget } from './TaskGraphTooltip'
import type { AttentionTaskIds } from '../hooks/useAttention'
import { TaskGraphEdges } from './TaskGraphEdges'
import { TaskGraphRows } from './TaskGraphRows'
import { edgesInWindow, nodesInWindow, type RowWindow } from './rowWindow'
import { TaskGanttBar, GanttBarDefs } from './TaskGanttBar'
import { TaskGanttRuler, RULER_HEIGHT } from './TaskGanttRuler'

// Width of the gutter between the two panes. The 3px resize handle is centered in
// it, so the leftover space on each side is the breathing room between the task
// cards / time grid and the divider.
const DIVIDER_GUTTER = 19

// Two-pane Pseudo-Gantt: a frozen left task column (sticky left) + a horizontally
// scrollable time pane with a sticky top ruler. Both panes share the same row `y`
// coordinates, so vertical scroll stays in lock step with no manual scroll-sync. A blank corner spacer keeps both panes' rows
// aligned beneath the ruler band. The left column reuses the same row renderer as
// the stacked canvas, so cards, indent guides, and workset section dividers render
// identically; a draggable divider (the app's VResizeHandle style) between the
// panes resizes that column.
export const TaskGanttCanvas = memo(function TaskGanttCanvas({ graph, rows, layout, searchMatchIds, linkedTaskIds, attentionTaskIds, highlight, selection, collapsedTaskIds, onSelectTask, onOpenTask, onClearSelection, onToggleCollapse, onPointerEnter, onPointerLeave, onResizeLeftWidth }: {
  graph: TaskGraphModel
  rows: RowWindow
  layout: GanttLayout
  searchMatchIds: Set<string>
  linkedTaskIds: Set<string>
  attentionTaskIds: AttentionTaskIds
  highlight: HighlightModel
  selection: Selection
  collapsedTaskIds: Set<string>
  onSelectTask: (id: string) => void
  onOpenTask: (id: string) => void
  onClearSelection: () => void
  onToggleCollapse: (id: string) => void
  onPointerEnter: (target: TooltipTarget) => void
  onPointerLeave: () => void
  onResizeLeftWidth: (width: number) => void
}) {
  const leftW = layout.leftWidth
  const timeW = layout.timeWidth
  const contentH = layout.bounds.height
  const [dragging, setDragging] = useState(false)

  // Drag the divider (computeGanttLayout clamps below the auto floor so cards never clip).
  const onDividerMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const startWidth = layout.leftWidth
    setDragging(true)
    const onMove = (ev: MouseEvent) => onResizeLeftWidth(startWidth + ev.clientX - startX)
    const onUp = () => {
      setDragging(false)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [layout.leftWidth, onResizeLeftWidth])

  return (
    <div className="flex" style={{ width: leftW + DIVIDER_GUTTER + timeW, position: 'relative' }}>
      {/* Left frozen task column — stays put during horizontal scroll. */}
      <div className="shrink-0" style={{ position: 'sticky', left: 0, zIndex: 2, width: leftW }}>
        <div style={{ position: 'sticky', top: 0, zIndex: 3, height: RULER_HEIGHT, backgroundColor: 'var(--sol-header-bg)', borderBottom: '1px solid var(--sol-border)' }} />
        <svg
          className="block"
          width={leftW}
          height={contentH}
          onClick={onClearSelection}
          style={{ backgroundColor: 'var(--sol-editor-bg)' }}
        >
          <TaskGraphRows
            graph={graph}
            rows={rows}
            layout={layout}
            searchMatchIds={searchMatchIds}
            linkedTaskIds={linkedTaskIds}
            attentionTaskIds={attentionTaskIds}
            highlight={highlight}
            selection={selection}
            collapsedTaskIds={collapsedTaskIds}
            onSelectTask={onSelectTask}
            onOpenTask={onOpenTask}
            onToggleCollapse={onToggleCollapse}
            onPointerEnter={onPointerEnter}
            onPointerLeave={onPointerLeave}
          />
        </svg>
      </div>

      {/* Resizable divider gutter — sticky just past the frozen column, so it stays
          at the column edge during horizontal scroll. The 3px handle is centered,
          leaving margin on both sides. Matches the app's VResizeHandle. */}
      <div
        className="shrink-0 flex justify-center"
        style={{ position: 'sticky', left: leftW, zIndex: 3, width: DIVIDER_GUTTER, height: RULER_HEIGHT + contentH, backgroundColor: 'var(--sol-editor-bg)' }}
      >
        <div
          role="separator"
          aria-orientation="vertical"
          data-testid="gantt-divider"
          onMouseDown={onDividerMouseDown}
          className="resize-handle-v shrink-0 cursor-col-resize relative"
          style={{ width: 3, backgroundColor: dragging ? 'var(--sol-accent)' : 'var(--sol-border)', transition: 'background-color var(--transition-fast)' }}
        />
      </div>

      {/* Time pane — bars + FS links over a synthetic-unit grid; scrolls horizontally. */}
      <div className="shrink-0" style={{ position: 'relative', width: timeW }}>
        <TaskGanttRuler ticks={layout.ruler.ticks} timeWidth={layout.timeWidth} />
        <svg className="block" width={timeW} height={contentH} onClick={onClearSelection}>
          <g data-layer="gridlines">
            {layout.ruler.ticks.map(tick => (
              <line
                key={tick.label}
                x1={tick.x}
                y1={0}
                x2={tick.x}
                y2={layout.bounds.height}
                stroke="var(--sol-border)"
                strokeWidth={1}
                opacity={0.15}
              />
            ))}
          </g>

          <TaskGraphEdges edges={edgesInWindow(layout, rows)} highlight={highlight} />

          <g data-layer="bars">
            <GanttBarDefs />
            {nodesInWindow(layout, rows).map(({ id }) => {
              // A group with no visible leaf has a row and no bar.
              const bar = layout.bars.get(id)
              return bar && (
                <TaskGanttBar
                  key={id}
                  id={id}
                  bar={bar}
                  leftWidth={layout.leftWidth + DIVIDER_GUTTER}
                  highlight={highlight}
                  isSelected={selection === id}
                  onClick={onSelectTask}
                  onOpen={onOpenTask}
                  onPointerEnter={onPointerEnter}
                  onPointerLeave={onPointerLeave}
                />
              )
            })}
          </g>
        </svg>
      </div>
    </div>
  )
})
