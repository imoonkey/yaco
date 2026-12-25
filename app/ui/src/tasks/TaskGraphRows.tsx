import { useState, type ReactNode } from 'react'
import type { GraphLayout, LayoutSection, TaskGraphModel } from './taskGraphModel'
import type { HighlightModel, Selection } from './taskGraphSelection'
import type { TooltipTarget } from './TaskGraphTooltip'
import type { AttentionTaskIds } from '../hooks/useAttention'
import type { AgentLooks } from './agentLook'
import { TaskGraphGroup } from './TaskGraphGroup'
import { TaskGraphNode } from './TaskGraphNode'
import { groupsInWindow, nodesInWindow, type RowWindow } from './rowWindow'
import { SECTION_FONT_SIZE } from './graphType'

export function TaskGraphSectionHeader({ section }: { section: LayoutSection }) {
  const labelWidth = section.label.length * 7 + 20
  const lineY = section.y + 13

  return (
    <g pointerEvents="none" opacity={0.95}>
      <text
        x={section.x}
        y={section.y + 17}
        fontSize={SECTION_FONT_SIZE}
        fontWeight={600}
        fill="var(--sol-text-faint)"
        letterSpacing="0"
      >
        {section.label}
      </text>
      <line
        x1={section.x + labelWidth}
        y1={lineY}
        x2={section.x + section.width}
        y2={lineY}
        stroke="var(--sol-border)"
        strokeWidth={1}
        opacity={0.55}
      />
    </g>
  )
}

export type TaskRowsProps = {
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
  onToggleCollapse: (id: string) => void
  onPointerEnter: (target: TooltipTarget) => void
  onPointerLeave: () => void
}

export function TaskGraphRows({ graph, rows, layout, searchMatchIds, linkedTaskIds, agentLooks, attentionTaskIds, highlight, selection, collapsedTaskIds, onSelectTask, onOpenTask, onToggleCollapse, onPointerEnter, onPointerLeave, edges }: TaskRowsProps & { edges?: ReactNode }) {
  const [focused, setFocused] = useState<string | null>(null)
  const groupById = new Map(layout.groups.map(g => [g.id, g]))

  return (
    <g>
      <style>{`.tg-focusable { outline: none; } .tg-focusable:focus-visible { outline: 2px solid var(--sol-focus-border); outline-offset: 2px; }`}</style>

      <g data-layer="sections">
        {layout.sections.map(section => (
          <TaskGraphSectionHeader key={section.id} section={section} />
        ))}
      </g>

      <g data-layer="guides">
        {groupsInWindow(layout, rows).map(group => (
          <TaskGraphGroup
            key={group.id}
            group={group}
            subtreeIds={graph.subtreeIdsByTask.get(group.id) ?? [group.id]}
            highlight={highlight}
          />
        ))}
      </g>

      {edges}

      <g data-layer="nodes" onFocus={e => setFocused(e.target.getAttribute('data-task-id'))}>
        {nodesInWindow(layout, rows, focused).map(node => {
          const task = graph.tasks.get(node.id)
          if (!task) return null
          return (
            <TaskGraphNode
              key={node.id}
              node={node}
              task={task}
              group={groupById.get(node.id)}
              highlight={highlight}
              isSelected={selection === node.id}
              isSearchMatch={searchMatchIds.has(node.id)}
              agentLooks={task.agents.length > 0 ? agentLooks : null}
              isLinkedToActiveSession={linkedTaskIds.has(node.id)}
              isAttentionBlocked={attentionTaskIds.blocked.has(node.id)}
              isAttentionDone={attentionTaskIds.done.has(node.id)}
              isCollapsed={collapsedTaskIds.has(node.id)}
              depCount={task.depends.length}
              onClick={onSelectTask}
              onOpen={onOpenTask}
              onToggleCollapse={onToggleCollapse}
              onPointerEnter={onPointerEnter}
              onPointerLeave={onPointerLeave}
            />
          )
        })}
      </g>
    </g>
  )
}
