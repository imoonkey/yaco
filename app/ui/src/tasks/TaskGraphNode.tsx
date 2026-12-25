import { memo } from 'react'
import type { LayoutNode, TaskGraphTask, LayoutGroup } from './taskGraphModel'
import { NODE_HEIGHT } from './taskGraphModel'
import type { HighlightModel } from './taskGraphSelection'
import type { TooltipTarget } from './TaskGraphTooltip'
import { STATE_COLORS, getWorktreeColor } from './taskGraphConstants'
import { AGENT_MARK_W, buildRail, RAIL_GAP, RAIL_PADX } from './metadataRail'
import { lookOf, looksForTask, type AgentLooks } from './agentLook'
import { StateGlyph } from '../components/StateMark'
import { TITLE_FONT_SIZE, ESTIMATE_FONT_SIZE, COUNT_FONT_SIZE, COUNT_CHAR_W, RAIL_FONT_SIZE } from './graphType'

let _titleMeasureCtx: CanvasRenderingContext2D | null | undefined
function measureTitleWidth(text: string): number {
  if (typeof document === 'undefined') return text.length * 7
  if (_titleMeasureCtx === undefined) {
    const ctx = document.createElement('canvas').getContext('2d')
    if (ctx) {
      const family = getComputedStyle(document.body).fontFamily || 'sans-serif'
      ctx.font = `400 ${TITLE_FONT_SIZE}px ${family}`
    }
    _titleMeasureCtx = ctx
  }
  return _titleMeasureCtx ? _titleMeasureCtx.measureText(text).width : text.length * 7
}

function fitTitle(title: string, width: number): string {
  if (measureTitleWidth(title) <= width) return title
  const chars = [...title]
  let fits = 0
  for (let low = 1, high = chars.length - 1; low <= high;) {
    const middle = (low + high) >> 1
    if (measureTitleWidth(`${chars.slice(0, middle).join('')}…`) <= width) { fits = middle; low = middle + 1 }
    else high = middle - 1
  }
  return `${chars.slice(0, fits).join('').trimEnd()}…`
}

function StateDot({ state, cx, cy }: { state: string; cx: number; cy: number }) {
  const color = STATE_COLORS[state] ?? 'var(--sol-base1)'
  const r = 3.5

  if (state === 'done') {
    return <circle cx={cx} cy={cy} r={r} fill={color} />
  }
  if (state === 'running') {
    return (
      <>
        <circle cx={cx} cy={cy} r={r} fill="none" stroke={color} strokeWidth={1.5} />
        <path d={`M ${cx} ${cy - r} A ${r} ${r} 0 0 1 ${cx} ${cy + r} Z`} fill={color} />
      </>
    )
  }
  if (state === 'blocked') {
    return (
      <>
        <circle cx={cx} cy={cy} r={r} fill="none" stroke={color} strokeWidth={1.5} />
        <line x1={cx - r * 0.6} y1={cy - r * 0.6} x2={cx + r * 0.6} y2={cy + r * 0.6} stroke={color} strokeWidth={1.5} strokeLinecap="round" />
      </>
    )
  }
  if (state === 'cancelled') {
    return (
      <>
        <circle cx={cx} cy={cy} r={r} fill="none" stroke={color} strokeWidth={1.5} />
        <line x1={cx - r * 0.6} y1={cy} x2={cx + r * 0.6} y2={cy} stroke={color} strokeWidth={1.5} strokeLinecap="round" />
      </>
    )
  }
  return <circle cx={cx} cy={cy} r={r} fill="none" stroke={color} strokeWidth={1.5} />
}

function getNodeOpacity(node: LayoutNode, highlight: HighlightModel): number {
  if (!highlight.dimUnrelated) return 1
  const { id } = node
  if (highlight.activeTaskIds.has(id) || highlight.directTaskIds.has(id)) return 1
  if (highlight.upstreamTaskIds.has(id) || highlight.downstreamTaskIds.has(id)) return 0.55
  return 0.22
}

function getNodeFill(node: LayoutNode, highlight: HighlightModel, worktree: string | null): string {
  if (highlight.upstreamTaskIds.has(node.id)) return 'var(--sol-orange)'
  if (highlight.downstreamTaskIds.has(node.id)) return 'var(--sol-cyan)'
  if (worktree) return getWorktreeColor(worktree)
  return 'var(--sol-editor-bg)'
}

function getNodeFillOpacity(node: LayoutNode, highlight: HighlightModel, worktree: string | null): number {
  if (highlight.upstreamTaskIds.has(node.id) || highlight.downstreamTaskIds.has(node.id)) return 0.12
  if (worktree) return 0.1
  return 1
}

export const TaskGraphNode = memo(function TaskGraphNode({ node, task, group, highlight, isSelected, isSearchMatch, agentLooks, isLinkedToActiveSession, isAttentionBlocked, isAttentionDone, isCollapsed, depCount, onClick, onOpen, onToggleCollapse, onPointerEnter, onPointerLeave }: {
  node: LayoutNode
  task: TaskGraphTask
  group?: LayoutGroup
  highlight: HighlightModel
  isSelected: boolean
  isSearchMatch: boolean
  agentLooks: AgentLooks
  isLinkedToActiveSession: boolean
  isAttentionBlocked: boolean
  isAttentionDone: boolean
  isCollapsed: boolean
  depCount: number
  onClick: (id: string) => void
  onOpen: (id: string) => void
  onToggleCollapse: (id: string) => void
  onPointerEnter: (target: TooltipTarget) => void
  onPointerLeave: () => void
}) {
  // A task of the active terminal session stays readable also when a selection dims the others.
  const opacity = isLinkedToActiveSession ? 1 : getNodeOpacity(node, highlight)

  const strokeColor = isSearchMatch ? 'var(--sol-violet)' : isSelected ? 'var(--sol-accent)' : 'var(--sol-border)'
  const strokeW = isSearchMatch || isSelected ? 1.5 : 1

  const hasGroupAffordances = task.hasChildren
  const chevronWidth = hasGroupAffordances ? 18 : 0
  const estimateWidth = task.estimate ? 4 + 7 * task.estimate.length : 0
  const progressText = group ? `${group.progress.done}/${group.progress.total}` : ''
  // Reserved also without a count, so that the metadata of all rows ends at the same edge.
  const rightLabelWidth = Math.max(32, progressText.length * COUNT_CHAR_W + 5)

  const titleY = node.y + NODE_HEIGHT / 2 + 4.5

  // The tags get only the space that the complete title leaves.
  const titleClipX = node.x + chevronWidth + 22 + estimateWidth
  const titleTextX = node.x + chevronWidth + 24 + estimateWidth
  const rightLabelX = node.x + node.width - rightLabelWidth
  const titleAreaEnd = rightLabelX - RAIL_GAP
  const fullTitleWidth = measureTitleWidth(task.title)
  // The mark of the agents has its room also beside a long title.
  const railStart = Math.min(titleTextX + fullTitleWidth + RAIL_GAP, titleAreaEnd - AGENT_MARK_W)
  const rail = buildRail(task, railStart, titleAreaEnd, agentLooks)
  const clipRight = rail.length ? rail[0].x - RAIL_GAP : titleAreaEnd
  const titleClipWidth = Math.max(0, clipRight - titleClipX)
  const looks = looksForTask(agentLooks, task.state)
  const agentsLabel = looks ? task.agents.map(agent => `, agent ${agent}: ${lookOf(looks, agent).label}`).join('') : ''
  const railTextY = node.y + NODE_HEIGHT / 2 + 3.7

  return (
    <g
      tabIndex={0}
      role="button"
      aria-label={`Task: ${task.title}, status: ${task.state}${agentsLabel}`}
      aria-pressed={isSelected}
      data-task-id={node.id}
      data-selected={isSelected ? 'true' : 'false'}
      onClick={(e) => { e.stopPropagation(); onClick(node.id) }}
      onDoubleClick={(e) => { e.stopPropagation(); onOpen(node.id) }}
      onPointerEnter={() => onPointerEnter({
        id: node.id,
        graphX: node.x + node.width / 2,
        graphY: node.y,
        graphH: node.height,
      })}
      onPointerLeave={onPointerLeave}
      style={{ cursor: 'pointer', transition: 'opacity 150ms ease-out' }}
      className="tg-focusable"
      opacity={opacity}
    >
      <rect
        x={node.x}
        y={node.y}
        width={node.width}
        height={NODE_HEIGHT}
        rx={6}
        fill={getNodeFill(node, highlight, task.worktree)}
        fillOpacity={getNodeFillOpacity(node, highlight, task.worktree)}
        stroke={strokeColor}
        strokeWidth={strokeW}
      />

      {task.worktree && (
        <rect
          x={node.x + node.width - 3}
          y={node.y + 6}
          width={2.5}
          height={NODE_HEIGHT - 12}
          rx={1.25}
          fill={getWorktreeColor(task.worktree)}
          opacity={0.7}
        />
      )}

      {isSelected && (
        <rect
          x={node.x}
          y={node.y + 6}
          width={2.5}
          height={NODE_HEIGHT - 12}
          rx={1.25}
          fill={'var(--sol-accent)'}
        />
      )}

      {(isAttentionBlocked || isAttentionDone) && (
        <g
          data-attention={isAttentionBlocked ? 'blocked' : 'done'}
          aria-label={isAttentionBlocked ? 'Task blocked — needs you' : 'Task done'}
        >
          <circle
            cx={node.x + node.width - 7}
            cy={node.y + 7}
            r={4.5}
            fill={isAttentionBlocked ? 'var(--sol-red)' : 'var(--sol-green)'}
            stroke={'var(--sol-editor-bg)'}
            strokeWidth={1.5}
          />
          {isAttentionBlocked ? (
            <line
              x1={node.x + node.width - 9} y1={node.y + 5}
              x2={node.x + node.width - 5} y2={node.y + 9}
              stroke={'var(--sol-editor-bg)'} strokeWidth={1.2} strokeLinecap="round"
            />
          ) : (
            <path
              d={`M ${node.x + node.width - 9.2} ${node.y + 7} l 1.6 1.6 l 2.8 -3`}
              fill="none" stroke={'var(--sol-editor-bg)'} strokeWidth={1.2}
              strokeLinecap="round" strokeLinejoin="round"
            />
          )}
        </g>
      )}

      {isSearchMatch && (
        <rect
          x={node.x - 3}
          y={node.y - 3}
          width={node.width + 6}
          height={NODE_HEIGHT + 6}
          rx={9}
          fill="none"
          stroke={'var(--sol-violet)'}
          strokeWidth={1}
          strokeDasharray="4 3"
          opacity={0.5}
        />
      )}

      {isLinkedToActiveSession && (
        <rect
          x={node.x - 2}
          y={node.y - 2}
          width={node.width + 4}
          height={NODE_HEIGHT + 4}
          rx={8}
          fill="none"
          stroke={'var(--sol-green)'}
          strokeWidth={1.5}
          opacity={0.9}
        />
      )}

      {hasGroupAffordances && (
        <g
          onClick={(e) => { e.stopPropagation(); onToggleCollapse(node.id) }}
          onDoubleClick={(e) => { e.stopPropagation() }}
          style={{ cursor: 'pointer' }}
        >
          <rect x={node.x} y={node.y} width={18} height={NODE_HEIGHT} fill="transparent" rx={6} />
          <path
            d={isCollapsed
              ? `M ${node.x + 7} ${node.y + NODE_HEIGHT / 2 - 3.5} l 4.5 3.5 -4.5 3.5`
              : `M ${node.x + 5.5} ${node.y + NODE_HEIGHT / 2 - 2.5} l 3.5 4.5 3.5 -4.5`
            }
            fill="none"
            stroke={'var(--sol-base1)'}
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      )}

      <StateDot state={task.state} cx={node.x + chevronWidth + 12} cy={node.y + NODE_HEIGHT / 2} />

      {task.estimate && (
        <text
          x={node.x + chevronWidth + 22}
          y={titleY}
          fontSize={ESTIMATE_FONT_SIZE}
          fontWeight={600}
          fill={'var(--sol-muted)'}
          opacity={0.7}
          letterSpacing="0.03em"
          style={{ textTransform: 'uppercase' }}
        >
          {task.estimate}
        </text>
      )}

      <clipPath id={`clip-${node.id}`}>
        <rect
          x={titleClipX}
          y={node.y}
          width={titleClipWidth}
          height={NODE_HEIGHT}
        />
      </clipPath>

      <text
        x={node.x + chevronWidth + 24 + estimateWidth}
        y={titleY}
        fontSize={TITLE_FONT_SIZE}
        fontWeight={400}
        fill={'var(--sol-text-dark)'}
        letterSpacing="-0.01em"
        clipPath={`url(#clip-${node.id})`}
      >
        {fitTitle(task.title, clipRight - titleTextX)}
      </text>

      {hasGroupAffordances && progressText && (
        <text
          x={node.x + node.width - 10}
          y={titleY}
          fontSize={COUNT_FONT_SIZE}
          fontWeight={400}
          textAnchor="end"
          fill={'var(--sol-muted)'}
          opacity={0.85}
        >
          {progressText}
        </text>
      )}

      {!hasGroupAffordances && depCount > 0 && (
        <text
          x={node.x + node.width - 10}
          y={titleY}
          fontSize={COUNT_FONT_SIZE}
          fontWeight={400}
          textAnchor="end"
          fill={'var(--sol-muted)'}
          opacity={0.75}
        >
          {depCount}
        </text>
      )}

      {rail.map(item => (
        <g key={item.key}>
          {item.text && (
            <rect
              x={item.x}
              y={node.y + NODE_HEIGHT / 2 - 9}
              width={item.width}
              height={18}
              rx={4}
              fill={item.color}
              fillOpacity={0.12}
            />
          )}
          {item.mark && (
            <g data-agent-mark={item.mark} transform={`translate(${item.text ? item.x + RAIL_PADX : item.x} ${node.y + NODE_HEIGHT / 2 - 6})`}>
              <StateGlyph kind={item.mark} />
            </g>
          )}
          <text
            x={item.x + item.width - RAIL_PADX}
            y={railTextY}
            textAnchor="end"
            fontSize={RAIL_FONT_SIZE}
            fontWeight={500}
            fill={item.color}
            fontFamily={'var(--font-mono)'}
            letterSpacing="0"
          >
            {item.text}
          </text>
        </g>
      ))}
    </g>
  )
})
