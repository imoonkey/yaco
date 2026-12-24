export type Rect = { x: number; y: number; width: number; height: number }

export type Point = { x: number; y: number }

export type DragKind = 'tab' | 'group' | 'dock'

export type DropPayload = { kind: DragKind }

export type Region = 'left' | 'center' | 'right'

export type TargetKind = 'group' | 'body' | 'sidebar' | 'edge'

export type DropTarget = { region: Region; kind: TargetKind }

export type Zone =
  | 'left' | 'right' | 'up' | 'down'
  | 'center'
  | 'tab'
  | 'sidebar'
  | 'edge'

export type BodyZone = 'left' | 'right' | 'up' | 'down' | 'center'

export type EdgeSide = 'left' | 'right'

export function tabInsertIndex(tabRects: readonly Rect[], x: number): number {
  let i = 0
  while (i < tabRects.length && x >= tabRects[i].x + tabRects[i].width / 2) i++
  return i
}

export function sidebarInsertIndex(itemRects: readonly Rect[], y: number): number {
  let i = 0
  while (i < itemRects.length && y >= itemRects[i].y + itemRects[i].height / 2) i++
  return i
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)

/** The central third of both axes is `center`; elsewhere the nearest edge wins. */
export function bodyDropZone(rect: Rect, point: Point): BodyZone {
  if (rect.width <= 0 || rect.height <= 0) return 'center'
  const fx = clamp01((point.x - rect.x) / rect.width)
  const fy = clamp01((point.y - rect.y) / rect.height)
  if (fx >= 1 / 3 && fx <= 2 / 3 && fy >= 1 / 3 && fy <= 2 / 3) return 'center'
  const dist = { left: fx, right: 1 - fx, up: fy, down: 1 - fy }
  const min = Math.min(dist.left, dist.right, dist.up, dist.down)
  if (min === dist.left) return 'left'
  if (min === dist.right) return 'right'
  if (min === dist.up) return 'up'
  return 'down'
}

export const EDGE_BAND_PX = 24

const SPLIT_ZONES: readonly Zone[] = ['left', 'right', 'up', 'down']

/** Left has docks only, right has docks and one group, the center has no docks. An empty set is
 * an illegal drop. `normalize` in panelLayoutModel enforces the same rules. */
export function legalZones(payload: DropPayload, target: DropTarget): Set<Zone> {
  const { kind: pk } = payload
  const { region, kind } = target
  switch (kind) {
    case 'group':
      if (region !== 'center') return new Set()
      if (pk === 'tab') return new Set(['tab'])
      if (pk === 'group') return new Set(['center'])
      return new Set()
    case 'body':
      if (region !== 'center') return new Set()
      if (pk === 'tab') return new Set([...SPLIT_ZONES, 'center'])
      if (pk === 'group') return new Set(SPLIT_ZONES)
      return new Set()
    case 'sidebar':
      if (pk === 'dock') return new Set(['sidebar'])
      return region === 'right' ? new Set(['center']) : new Set()
    case 'edge':
      if (pk === 'dock') return new Set(['edge'])
      return region === 'right' ? new Set(['edge']) : new Set()
  }
}
