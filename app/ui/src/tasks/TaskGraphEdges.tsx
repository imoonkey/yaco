import type { LayoutEdge } from './taskGraphModel'
import type { HighlightModel } from './taskGraphSelection'
import { COUNT_FONT_SIZE } from './graphType'

const COLORS = {
  default: 'var(--sol-base1)',
  upstream: 'var(--sol-orange)',
  downstream: 'var(--sol-cyan)',
  cycle: 'var(--sol-red)',
}

const isIn = (edge: LayoutEdge, edgeIds: Set<string>) =>
  edgeIds.has(edge.id) || !!edge.originalEdgeIds?.some(id => edgeIds.has(id))

function edgeKind(edge: LayoutEdge, highlight: HighlightModel): keyof typeof COLORS {
  if (edge.isCycle) return 'cycle'
  if (!highlight.dimUnrelated || !isIn(edge, highlight.activeEdgeIds)) return 'default'
  if (highlight.upstreamTaskIds.has(edge.sourceId)) return 'upstream'
  if (highlight.downstreamTaskIds.has(edge.targetId)) return 'downstream'
  return 'default'
}

function edgeOpacity(edge: LayoutEdge, highlight: HighlightModel): number {
  if (edge.isCycle) return 0.7
  if (!highlight.dimUnrelated) return 0.45
  if (isIn(edge, highlight.directEdgeIds)) return 0.95
  if (isIn(edge, highlight.activeEdgeIds)) return 0.28
  return 0.06
}

function edgeWidth(edge: LayoutEdge, highlight: HighlightModel): number {
  if (!highlight.dimUnrelated) return 1.5
  if (isIn(edge, highlight.directEdgeIds)) return 2.2
  return 1
}

function getEdgeMidpoint(path: string): { x: number; y: number } | null {
  const match = path.match(/^M\s+([\d.]+),([\d.]+)\s+C\s+[\d.]+,[\d.]+\s+[\d.]+,[\d.]+\s+([\d.]+),([\d.]+)$/)
  if (!match) return null
  return {
    x: (parseFloat(match[1]) + parseFloat(match[3])) / 2,
    y: (parseFloat(match[2]) + parseFloat(match[4])) / 2,
  }
}

export function TaskGraphEdges({ edges, highlight }: {
  edges: LayoutEdge[]
  highlight: HighlightModel
}) {
  return (
    <g data-layer="edges">
      <defs>
        {Object.entries(COLORS).map(([kind, color]) => (
          <marker key={kind} id={`arrow-${kind}`} viewBox="0 0 6 6" refX="6" refY="3"
            markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 0 L 6 3 L 0 6 z" fill={color} />
          </marker>
        ))}
      </defs>
      {edges.map(edge => {
        const kind = edgeKind(edge, highlight)
        const mid = edge.count > 1 ? getEdgeMidpoint(edge.path) : null
        return (
          <g key={edge.id}>
            <path
              d={edge.path}
              fill="none"
              stroke={COLORS[kind]}
              strokeWidth={edgeWidth(edge, highlight)}
              opacity={edgeOpacity(edge, highlight)}
              markerEnd={`url(#arrow-${kind})`}
              style={{
                transition: 'opacity 150ms ease-out, stroke 150ms ease-out, stroke-width 150ms ease-out',
                d: `path("${edge.path}")`,
              }}
            />
            {mid && (
              <text
                x={mid.x}
                y={mid.y - 4}
                fontSize={COUNT_FONT_SIZE}
                textAnchor="middle"
                fill={'var(--sol-base01)'}
                opacity={edgeOpacity(edge, highlight)}
              >
                ({edge.count})
              </text>
            )}
          </g>
        )
      })}
    </g>
  )
}
