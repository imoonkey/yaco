import {
  useCallback, useMemo, useRef, useState,
  type CSSProperties, type ReactNode, type RefObject,
} from 'react'
import { PanelHost } from './PanelHost'
import { compareKey, useCompareState } from './compareState'
import { PanelGroup } from './PanelGroup'
import { PanelChromeContext, type PanelChromeSlot } from './panelChrome'
import { usePanelResize, type BasisResolver } from './usePanelResize'
import { VResizeHandle, HResizeHandle } from './ResizeHandle'
import {
  useWorkspaceEnv, useWorkspaceLayout, useWorkspaceSelection, useWorkspaceCommands,
  type PanelId, type SplitSide, type PanePlacement, type GroupPlacement,
} from './context'
import {
  FRAMED_BODY_CLASS, canonicalizeSplit, planSplitChildren,
  collectFramedLeaves,
} from './desktopTreeSizing'
import {
  editorInstancesInOrder, terminalInstancesInOrder, regionsOf, centerOf, firstCenterGroupId,
  firstGroupId, tabsInGroup, sidebarVisibility, minForChild, withRoomForChanges, SPLIT_HANDLE_PX,
} from './panelLayoutModel'
import { useDrag, isPaneDrag, type DragPayload } from './WorkspaceDragContext'
import { legalZones, sidebarInsertIndex, EDGE_BAND_PX, type Region, type EdgeSide } from './dndGeometry'
import { paneMarker, type PaneMarker } from './panelInstance'
import type { LayoutNode, LeafNode, SplitNode } from '../hooks/workspaceTypes'
import type { ResizeSplitOptions } from './panelLayoutModel'

type ResizeSplitChild = (splitId: string, childId: string, basis: number, options?: ResizeSplitOptions) => void
type MarkerFor = (type: PanelId, instanceId: string) => PaneMarker

type SidebarWiring = {
  leftId: string | null
  rightId: string | null
  centerId: string | null
  movePane: (id: string, placement: PanePlacement) => void
  moveLeafToEdge: (id: string, side: 'left' | 'right') => void
  moveTab: (fromGroupId: string, instanceId: string, toGroupId: string, toIndex: number) => void
  moveGroup: (groupId: string, placement: GroupPlacement) => void
  moveTabToSplit: (fromGroupId: string, instanceId: string, targetGroupId: string, side: SplitSide) => void
}

function firstDockLeafId(node: LayoutNode): string | null {
  if (node.kind === 'leaf') return node.id
  if (node.kind === 'split') {
    for (const c of node.children) { const id = firstDockLeafId(c.node); if (id) return id }
  }
  return null
}

const ROOT_SIZING: CSSProperties = { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, minHeight: 0 }

type Landmark = { role: string; label: string }

function computeLandmarks(root: LayoutNode): Record<string, Landmark> {
  const landmarks: Record<string, Landmark> = {}
  if (root.kind !== 'split') return landmarks
  const { left, center, right } = regionsOf(root)
  if (!center) return landmarks
  if (left) landmarks[left.id] = { role: 'navigation', label: 'Sidebar' }
  if (right) landmarks[right.id] = { role: 'complementary', label: 'Activity panel' }
  return landmarks
}

export type DesktopPanelTreeLayoutProps = {
  rootRef: RefObject<HTMLDivElement | null>
  searchOverlay: ReactNode | null
  onInteractionCapture: () => void
}

// react-dnd of the file tree sets dropEffect 'none' on the window for each drag that is not its
// own, and the drop is rejected.
const shieldPaneDrag = (e: React.DragEvent) => { if (isPaneDrag(e)) e.stopPropagation() }

export function DesktopPanelTreeLayout({ rootRef, searchOverlay, onInteractionCapture }: DesktopPanelTreeLayoutProps) {
  const { viewport: { isTouch }, project } = useWorkspaceEnv()
  const { panelLayout } = useWorkspaceLayout()
  const { focusedPane, activeEditorId, activeTerminalId } = useWorkspaceSelection()
  const commands = useWorkspaceCommands()
  const collapsePanel = commands.collapsePanel
  const resizeSplitChild = commands.resizeSplitChild

  const { roomy } = useCompareState(compareKey(project.name, project.worktree))
  const effectiveRoot = useMemo(() => (roomy ? withRoomForChanges(panelLayout) : panelLayout.desktop), [roomy, panelLayout])

  const regions = useMemo(() => regionsOf(effectiveRoot), [effectiveRoot])
  const visibleSidebars = useMemo(() => sidebarVisibility(effectiveRoot), [effectiveRoot])
  const drop = useMemo<SidebarWiring>(() => ({
    leftId: regions.left?.id ?? null,
    rightId: regions.right?.id ?? null,
    centerId: regions.center?.id ?? null,
    movePane: commands.movePane,
    moveLeafToEdge: commands.moveLeafToEdge,
    moveTab: commands.moveTab,
    moveGroup: commands.moveGroup,
    moveTabToSplit: commands.moveTabToSplit,
  }), [regions, commands])

  const editorCount = useMemo(() => editorInstancesInOrder(panelLayout.desktop).length, [panelLayout.desktop])
  const terminalCount = useMemo(() => terminalInstancesInOrder(panelLayout.desktop).length, [panelLayout.desktop])
  const markerFor = useCallback<MarkerFor>(
    (type, instanceId) => paneMarker(type, instanceId, focusedPane, activeEditorId, activeTerminalId, editorCount, terminalCount),
    [focusedPane, activeEditorId, activeTerminalId, editorCount, terminalCount],
  )

  const mainGroupId = useMemo(() => firstCenterGroupId(centerOf(panelLayout.desktop)), [panelLayout.desktop])

  const landmarks = useMemo(() => computeLandmarks(effectiveRoot), [effectiveRoot])

  const chromeSlots = useMemo(() => {
    const slots: Record<string, PanelChromeSlot> = {}
    for (const leaf of collectFramedLeaves(effectiveRoot)) {
      slots[leaf.panel] = {
        collapsed: leaf.collapsed,
        onToggle: () => collapsePanel(leaf.panel, !leaf.collapsed),
        // Collapsed: `h-full` against an auto flex-basis gives 0, and the next section covers the
        // row.
        containerClassName: leaf.collapsed ? 'flex flex-col shrink-0' : 'flex flex-col h-full min-h-0',
        bodyClassName: FRAMED_BODY_CLASS[leaf.panel] ?? 'flex-1 min-h-0 overflow-auto',
      }
    }
    return slots
  }, [effectiveRoot, collapsePanel])

  return (
    <PanelChromeContext.Provider value={chromeSlots}>
      <div
        ref={rootRef}
        className={`workspace-tree relative flex h-full w-full ${isTouch ? '' : 'select-none'}`}
        onMouseDownCapture={onInteractionCapture}
        onTouchStartCapture={onInteractionCapture}
        onKeyDownCapture={onInteractionCapture}
        // Stops the bubble before the window listeners of react-dnd. The drop targets below ran
        // already.
        onDragEnter={shieldPaneDrag}
        onDragOver={shieldPaneDrag}
        onDragLeave={shieldPaneDrag}
        onDrop={shieldPaneDrag}
      >
        {searchOverlay}
        <TreeNode
          node={effectiveRoot}
          sizing={ROOT_SIZING}
          resizeSplitChild={resizeSplitChild}
          markerFor={markerFor}
          mainGroupId={mainGroupId}
          landmarks={landmarks}
          drop={drop}
        />
        <EdgeStrips
          centerId={drop.centerId}
          leftVisible={visibleSidebars.left}
          rightVisible={visibleSidebars.right}
          moveLeafToEdge={drop.moveLeafToEdge}
        />
      </div>
    </PanelChromeContext.Provider>
  )
}

type TreeNodeProps = {
  node: LayoutNode
  sizing: CSSProperties
  resizeSplitChild: ResizeSplitChild
  markerFor: MarkerFor
  mainGroupId: string | null
  landmarks: Record<string, Landmark>
  drop: SidebarWiring
}

function TreeNode(props: TreeNodeProps) {
  const { node, sizing, drop } = props
  const region: Region | null = node.id === drop.leftId ? 'left' : node.id === drop.rightId ? 'right' : null
  if (region) {
    return (
      <SidebarDropLayer region={region} node={node} sizing={sizing} wiring={drop}>
        {renderNode({ ...props, sizing: ROOT_SIZING })}
      </SidebarDropLayer>
    )
  }
  return renderNode(props)
}

function renderNode(props: TreeNodeProps): ReactNode {
  const { node, sizing, resizeSplitChild, markerFor, mainGroupId, landmarks, drop } = props
  const landmark = landmarks[node.id]
  if (node.kind === 'split') {
    return <SplitView node={node} sizing={sizing} resizeSplitChild={resizeSplitChild} markerFor={markerFor} mainGroupId={mainGroupId} landmarks={landmarks} drop={drop} landmark={landmark} />
  }
  if (node.kind === 'tabs') {
    return <PanelGroup group={node} sizing={sizing} isMain={node.id === mainGroupId} markerFor={markerFor} />
  }
  return <LeafView node={node} sizing={sizing} landmark={landmark} />
}

function LeafView({ node, sizing, landmark }: { node: LeafNode; sizing: CSSProperties; landmark?: Landmark }) {
  return (
    <div
      data-node-id={node.id}
      data-panel-leaf={node.panel}
      data-dock-leaf={node.panel}
      role={landmark?.role}
      aria-label={landmark?.label}
      style={sizing}
      className="flex flex-col min-w-0 min-h-0"
    >
      <PanelHost id={node.panel} instanceId={node.id} />
    </div>
  )
}

function SplitView({ node, sizing, resizeSplitChild, markerFor, mainGroupId, landmarks, drop, landmark }: {
  node: SplitNode; sizing: CSSProperties; resizeSplitChild: ResizeSplitChild; markerFor: MarkerFor; mainGroupId: string | null
  landmarks: Record<string, Landmark>; drop: SidebarWiring; landmark?: Landmark
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const canonical = canonicalizeSplit(node)
  const items = planSplitChildren(canonical)
  const flexDir = node.axis === 'row' ? 'flex-row' : 'flex-col'

  // Each other visible child keeps its minimum size.
  const maxBasis = useCallback<BasisResolver>((child, axis) => {
    const el = containerRef.current
    if (!el) return Infinity
    const total = axis === 'row' ? el.clientWidth : el.clientHeight
    const handlePx = Math.max(0, items.length - 1) * SPLIT_HANDLE_PX
    let othersMin = 0
    for (const it of items) {
      if (it.child.node.id !== child.node.id) othersMin += minForChild(it.child.node, axis)
    }
    return Math.max(minForChild(child.node, axis), total - othersMin - handlePx)
  }, [items])
  const containerBasis = useCallback(() => {
    const el = containerRef.current
    if (!el) return 0
    return node.axis === 'row' ? el.clientWidth : el.clientHeight
  }, [node.axis])

  const children: ReactNode[] = []
  items.forEach((item, i) => {
    children.push(
      <TreeNode
        key={item.child.node.id}
        node={item.child.node}
        sizing={item.sizing}
        resizeSplitChild={resizeSplitChild}
        markerFor={markerFor}
        mainGroupId={mainGroupId}
        landmarks={landmarks}
        drop={drop}
      />,
    )
    if (i < items.length - 1) {
      const next = items[i + 1]
      children.push(
        <SplitResizeHandle
          key={`h:${item.child.node.id}:${next.child.node.id}`}
          split={canonical}
          handleIndex={i}
          resizeSplitChild={resizeSplitChild}
          maxBasis={maxBasis}
          containerBasis={containerBasis}
        />,
      )
    }
  })

  return (
    <div
      ref={containerRef}
      data-node-id={node.id}
      data-split-axis={node.axis}
      role={landmark?.role}
      aria-label={landmark?.label}
      style={sizing}
      className={`flex ${flexDir} min-w-0 min-h-0`}
    >
      {children}
    </div>
  )
}

function SplitResizeHandle({ split, handleIndex, resizeSplitChild, maxBasis, containerBasis }: {
  split: SplitNode; handleIndex: number; resizeSplitChild: ResizeSplitChild; maxBasis: BasisResolver; containerBasis: () => number
}) {
  const handle = usePanelResize({ split, handleIndex, resizeSplitChild, maxBasis, containerBasis })
  if (!handle.targetId) return null
  return split.axis === 'row'
    ? <VResizeHandle onMouseDown={handle.onMouseDown} isDragging={handle.isDragging} />
    : <HResizeHandle onMouseDown={handle.onMouseDown} isDragging={handle.isDragging} />
}

// An illegal target has no overlay, so the drop falls through. Behind it the normalization checks
// again.

type SidebarFeedback = { kind: 'line'; top: number } | { kind: 'merge' } | null
const SIDEBAR_INSERT_LINE_PX = 2

function SidebarDropLayer({ region, node, sizing, wiring, children }: {
  region: Region; node: LayoutNode; sizing: CSSProperties; wiring: SidebarWiring; children: ReactNode
}) {
  const drag = useDrag()
  const ref = useRef<HTMLDivElement>(null)
  const [feedback, setFeedback] = useState<SidebarFeedback>(null)
  const payload = drag.payload
  const active = !!payload && legalZones({ kind: payload.kind }, { region, kind: 'sidebar' }).size > 0

  // Also the group, so that a dock can land above or below it. In the order on the screen.
  const columnRows = (): { ids: string[]; rects: DOMRect[] } => {
    const el = ref.current
    const rows = el ? Array.from(el.querySelectorAll<HTMLElement>('[data-dock-leaf], [data-group-id]')) : []
    const seen = rows
      .map((r) => ({ id: r.dataset.nodeId ?? r.dataset.groupId ?? '', rect: r.getBoundingClientRect() }))
      .filter((r) => r.id)
      .sort((a, b) => a.rect.top - b.rect.top)
    return { ids: seen.map((r) => r.id), rects: seen.map((r) => r.rect) }
  }

  const onDragOver = (e: React.DragEvent) => {
    const p = drag.peek()
    if (!p || !isPaneDrag(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (p.kind !== 'dock') { setFeedback({ kind: 'merge' }); return }
    const { rects } = columnRows()
    const container = ref.current?.getBoundingClientRect()
    const ctop = container?.top ?? 0
    const idx = sidebarInsertIndex(rects, e.clientY)
    const rawTop = (idx < rects.length ? rects[idx].top : (rects[rects.length - 1]?.bottom ?? ctop)) - ctop
    const maxTop = Math.max(0, (container?.height ?? rawTop) - SIDEBAR_INSERT_LINE_PX)
    const top = Math.max(0, Math.min(rawTop, maxTop))
    setFeedback({ kind: 'line', top })
  }

  const dropDock = (p: Extract<DragPayload, { kind: 'dock' }>, clientY: number) => {
    const { ids, rects } = columnRows()
    if (ids.length === 0) {
      const anchor = firstGroupId(node) ?? node.id
      wiring.movePane(p.instanceId, { targetId: anchor, side: 'above' })
      return
    }
    const idx = sidebarInsertIndex(rects, clientY)
    const placement: PanePlacement = idx < ids.length
      ? { targetId: ids[idx], side: 'above' }
      : { targetId: ids[ids.length - 1], side: 'below' }
    wiring.movePane(p.instanceId, placement)
  }

  // Never a second group in the right sidebar.
  const dropGroupOrTab = (p: Exclude<DragPayload, { kind: 'dock' }>) => {
    const groupId = firstGroupId(node)
    if (groupId) {
      if (p.kind === 'tab') wiring.moveTab(p.fromGroupId, p.instanceId, groupId, tabsInGroup(node, groupId).length)
      else if (p.groupId !== groupId) wiring.moveGroup(p.groupId, { kind: 'merge', targetGroupId: groupId })
      return
    }
    const anchor = firstDockLeafId(node)
    if (!anchor) return
    if (p.kind === 'tab') wiring.moveTabToSplit(p.fromGroupId, p.instanceId, anchor, 'above')
    else wiring.moveGroup(p.groupId, { kind: 'beside', targetId: anchor, side: 'above' })
  }

  const onDrop = (e: React.DragEvent) => {
    const p = drag.peek()
    setFeedback(null)
    if (!p || !isPaneDrag(e)) return
    if (legalZones({ kind: p.kind }, { region, kind: 'sidebar' }).size === 0) return
    e.preventDefault()
    if (p.kind === 'dock') dropDock(p, e.clientY)
    else dropGroupOrTab(p)
    drag.clear()
  }

  return (
    <div ref={ref} style={sizing} className="relative flex min-w-0 min-h-0">
      {children}
      {active && (
        <div
          data-sidebar-drop={region}
          className="absolute inset-0"
          style={{ zIndex: 20 }}
          onDragOver={onDragOver}
          onDragLeave={() => setFeedback(null)}
          onDrop={onDrop}
        >
          {feedback?.kind === 'merge' && (
            <div className="absolute inset-0 pointer-events-none" style={{ border: '2px solid var(--sol-accent)', background: 'var(--sol-accent)', opacity: 0.15 }} />
          )}
          {feedback?.kind === 'line' && (
            <div
              data-testid="sidebar-insertion-line"
              className="absolute left-0 right-0 pointer-events-none"
              style={{ top: feedback.top, height: SIDEBAR_INSERT_LINE_PX, background: 'var(--sol-accent)' }}
            />
          )}
        </div>
      )}
    </div>
  )
}

// Not beside the center: the normalization would move the dock to the left sidebar.
function EdgeStrips({ centerId, leftVisible, rightVisible, moveLeafToEdge }: {
  centerId: string | null
  leftVisible: boolean
  rightVisible: boolean
  moveLeafToEdge: SidebarWiring['moveLeafToEdge']
}) {
  const drag = useDrag()
  const [hot, setHot] = useState<EdgeSide | null>(null)
  const payload = drag.payload
  if (!payload || payload.kind !== 'dock' || !centerId) return null
  const strip = (side: EdgeSide) => (
    <div
      key={side}
      data-edge-strip={side}
      className="absolute top-0 bottom-0"
      style={{
        left: side === 'left' ? 0 : undefined,
        right: side === 'right' ? 0 : undefined,
        width: EDGE_BAND_PX,
        zIndex: 30,
        background: hot === side ? 'var(--sol-accent)' : 'transparent',
        opacity: hot === side ? 0.25 : undefined,
      }}
      onDragOver={(e) => { const p = drag.peek(); if (!p || p.kind !== 'dock' || !isPaneDrag(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setHot(side) }}
      onDragLeave={() => setHot(null)}
      onDrop={(e) => { const p = drag.peek(); setHot(null); if (!p || p.kind !== 'dock' || !isPaneDrag(e)) return; e.preventDefault(); moveLeafToEdge(p.instanceId, side); drag.clear() }}
    />
  )
  return <>{!leftVisible && strip('left')}{!rightVisible && strip('right')}</>
}
