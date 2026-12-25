import type { LayoutGroup } from './taskGraphModel'
import type { HighlightModel } from './taskGraphSelection'

export function TaskGraphGroup({ group, subtreeIds, highlight }: {
  group: LayoutGroup
  subtreeIds: string[]
  highlight: HighlightModel
}) {
  if (group.childIds.length === 0) return null

  const isDimmed = highlight.dimUnrelated &&
    !subtreeIds.some(id => highlight.activeTaskIds.has(id) || highlight.upstreamTaskIds.has(id) || highlight.downstreamTaskIds.has(id))

  return (
    <line
      x1={group.guideX}
      y1={group.guideY1}
      x2={group.guideX}
      y2={group.guideY2}
      stroke={'var(--sol-border)'}
      strokeWidth={1.5}
      strokeDasharray="3 3"
      opacity={isDimmed ? 0.15 : 0.5}
      style={{ transition: 'opacity 150ms ease-out' }}
    />
  )
}
