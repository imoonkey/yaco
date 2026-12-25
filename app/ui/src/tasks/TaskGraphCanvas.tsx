import { memo } from 'react'
import type { GraphLayout, TaskGraphModel } from './taskGraphModel'
import type { HighlightModel } from './taskGraphSelection'
import type { Selection } from './taskGraphSelection'
import type { TooltipTarget } from './TaskGraphTooltip'
import type { AttentionTaskIds } from '../hooks/useAttention'
import type { AgentLooks } from './agentLook'
import { TaskGraphEdges } from './TaskGraphEdges'
import { TaskGraphRows } from './TaskGraphRows'
import { edgesInWindow, type RowWindow } from './rowWindow'

export const TaskGraphCanvas = memo(function TaskGraphCanvas({ graph, rows, layout, searchMatchIds, linkedTaskIds, agentLooks, attentionTaskIds, highlight, selection, collapsedTaskIds, onSelectTask, onOpenTask, onClearSelection, onToggleCollapse, onPointerEnter, onPointerLeave }: {
  graph: TaskGraphModel
  rows: RowWindow
  layout: GraphLayout
  searchMatchIds: Set<string>
  linkedTaskIds: Set<string>
  agentLooks: AgentLooks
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
}) {
  return (
    <svg
      className="block"
      width={layout.bounds.width}
      height={layout.bounds.height}
      onClick={onClearSelection}
    >
      <TaskGraphRows
        graph={graph}
        rows={rows}
        layout={layout}
        searchMatchIds={searchMatchIds}
        linkedTaskIds={linkedTaskIds}
        agentLooks={agentLooks}
        attentionTaskIds={attentionTaskIds}
        highlight={highlight}
        selection={selection}
        collapsedTaskIds={collapsedTaskIds}
        onSelectTask={onSelectTask}
        onOpenTask={onOpenTask}
        onToggleCollapse={onToggleCollapse}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        edges={<TaskGraphEdges edges={edgesInWindow(layout, rows)} highlight={highlight} />}
      />
    </svg>
  )
})
