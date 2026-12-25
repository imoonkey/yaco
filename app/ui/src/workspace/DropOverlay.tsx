// `legalZones` is empty outside the center. Without `preventDefault` the browser refuses the drop.
import { useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useDrag, isPaneDrag } from './WorkspaceDragContext'
import type { GroupPlacement, SplitSide } from './context'
import { bodyDropZone, legalZones, type BodyZone, type Region, type Rect } from './dndGeometry'

const SIDE_OF: Record<Exclude<BodyZone, 'center'>, SplitSide> = {
  left: 'left', right: 'right', up: 'above', down: 'below',
}

const ZONE_BOX: Record<BodyZone, CSSProperties> = {
  center: { inset: 0 },
  left: { left: 0, top: 0, bottom: 0, width: '50%' },
  right: { right: 0, top: 0, bottom: 0, width: '50%' },
  up: { left: 0, right: 0, top: 0, height: '50%' },
  down: { left: 0, right: 0, bottom: 0, height: '50%' },
}

const toRect = (r: DOMRect): Rect => ({ x: r.left, y: r.top, width: r.width, height: r.height })

export type DropOverlayProps = {
  groupId: string
  region: Region
  tabCount: number
  onMoveTab: (fromGroupId: string, instanceId: string, toGroupId: string, toIndex: number) => void
  onMoveTabToSplit: (fromGroupId: string, instanceId: string, targetGroupId: string, side: SplitSide) => void
  onMoveGroup: (groupId: string, placement: GroupPlacement) => void
  children?: ReactNode
}

export function DropOverlay(props: DropOverlayProps) {
  const { groupId, region, tabCount, onMoveTab, onMoveTabToSplit, onMoveGroup, children } = props
  const drag = useDrag()
  const ref = useRef<HTMLDivElement>(null)
  const [zone, setZone] = useState<BodyZone | null>(null)

  // A foreign drag has no pane mime, so check it and the payload.
  const resolve = (e: React.DragEvent): BodyZone | null => {
    const payload = drag.peek()
    if (!payload || !isPaneDrag(e) || !ref.current) return null
    const z = bodyDropZone(toRect(ref.current.getBoundingClientRect()), { x: e.clientX, y: e.clientY })
    return legalZones({ kind: payload.kind }, { region, kind: 'body' }).has(z) ? z : null
  }

  const onDragOver = (e: React.DragEvent) => {
    const z = resolve(e)
    if (!z) { setZone(null); return }
    e.preventDefault()
    setZone(z)
  }

  const onDragLeave = (e: React.DragEvent) => {
    if (!ref.current?.contains(e.relatedTarget as Node | null)) setZone(null)
  }

  const onDrop = (e: React.DragEvent) => {
    const z = resolve(e)
    setZone(null)
    if (!z) return
    e.preventDefault()
    const payload = drag.peek()
    if (!payload) return
    if (z === 'center') {
      // A group merges through the tab bar, not here.
      if (payload.kind === 'tab') onMoveTab(payload.fromGroupId, payload.instanceId, groupId, tabCount)
    } else if (payload.kind === 'tab') {
      onMoveTabToSplit(payload.fromGroupId, payload.instanceId, groupId, SIDE_OF[z])
    } else if (payload.kind === 'group') {
      onMoveGroup(payload.groupId, { kind: 'beside', targetId: groupId, side: SIDE_OF[z] })
    }
    drag.clear()
  }

  return (
    <div
      ref={ref}
      className="relative flex flex-col flex-1 min-w-0 min-h-0"
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {children}
      {zone && drag.payload && (
        <div
          data-testid="drop-zone"
          data-zone={zone}
          aria-hidden="true"
          className="absolute pointer-events-none z-10"
          style={{
            ...ZONE_BOX[zone],
            backgroundColor: 'color-mix(in srgb, var(--sol-accent) 18%, transparent)',
            border: '1px solid var(--sol-accent)',
          }}
        />
      )}
    </div>
  )
}
