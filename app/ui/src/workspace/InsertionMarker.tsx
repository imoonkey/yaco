import type { CSSProperties } from 'react'

const MARKER_STYLE: CSSProperties = {
  width: 2,
  alignSelf: 'stretch',
  flexShrink: 0,
  backgroundColor: 'var(--sol-accent)',
  pointerEvents: 'none',
}

export function InsertionMarker() {
  return <div data-testid="insertion-marker" aria-hidden="true" style={MARKER_STYLE} />
}
