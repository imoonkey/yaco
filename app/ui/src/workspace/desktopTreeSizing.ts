// One expanded child of a split has `grow` and takes the slack; none when all are collapsed. A
// collapsed panel in a column is only its header and has no size.
import { getPanelMeta } from './panelMeta'
import { minForChild } from './panelLayoutModel'
import type { PanelId } from './context'
import type { LayoutNode, SplitNode, SplitChild, SplitAxis } from '../hooks/workspaceTypes'
import type { CSSProperties } from 'react'

export function isCollapsedLeaf(node: LayoutNode): boolean {
  return node.kind === 'leaf'
    && node.collapsed === true
    && getPanelMeta(node.panel)?.chrome === 'framed'
}

/** In a row it keeps its width, or the column would shrink to the width of the header. */
function isCollapsedForAxis(node: LayoutNode, axis: SplitAxis): boolean {
  return axis === 'col' && isCollapsedLeaf(node)
}

function pickAbsorber(visible: SplitChild[], axis: SplitAxis): SplitChild | undefined {
  const grow = visible.find((c) => c.grow === true && !isCollapsedForAxis(c.node, axis))
  if (grow) return grow
  for (let i = visible.length - 1; i >= 0; i--) {
    if (!isCollapsedForAxis(visible[i].node, axis)) return visible[i]
  }
  return visible[visible.length - 1]
}

/** Only for the render. The ids stay, so that a resize still finds the real tree. */
export function canonicalizeSplit(split: SplitNode): SplitNode {
  const axis = split.axis
  const visible = split.children.filter((c) => c.hidden !== true)
  const absorber = pickAbsorber(visible, axis)
  const children = split.children.map((c) => {
    if (c.hidden === true) return c
    if (isCollapsedForAxis(c.node, axis)) {
      const { basis: _basis, grow: _grow, ...rest } = c
      return rest
    }
    if (c === absorber) return c.grow === true ? c : { ...c, grow: true }
    if (c.grow === true) {
      // A second expanded grow child: only one takes the slack.
      const { grow: _grow, ...rest } = c
      return rest
    }
    return c
  })
  return { ...split, children }
}

export type SplitItem = { child: SplitChild; sizing: CSSProperties; collapsed: boolean }

export function planSplitChildren(canonical: SplitNode): SplitItem[] {
  const axis = canonical.axis
  return canonical.children
    .filter((c) => c.hidden !== true)
    .map((child) => {
      if (isCollapsedForAxis(child.node, axis)) {
        return { child, collapsed: true, sizing: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto' } }
      }
      if (child.grow === true) {
        return {
          child, collapsed: false,
          sizing: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, minHeight: 0 },
        }
      }
      const basis = typeof child.basis === 'number' && Number.isFinite(child.basis)
        ? child.basis
        : minForChild(child.node, axis)
      return { child, collapsed: false, sizing: { flexGrow: 0, flexShrink: 0, flexBasis: basis } }
    })
}

export const FRAMED_BODY_CLASS: Record<string, string> = {
  projects: 'flex-1 min-h-0 overflow-y-auto',
  files: 'flex-1 min-h-0 flex flex-col',
  changes: 'flex-1 min-h-0 overflow-y-auto py-1',
  sessions: 'flex-1 min-h-0 overflow-hidden',
}

export type FramedLeafInfo = { id: string; panel: PanelId; collapsed: boolean }

export function collectFramedLeaves(node: LayoutNode, out: FramedLeafInfo[] = []): FramedLeafInfo[] {
  if (node.kind === 'leaf') {
    if (getPanelMeta(node.panel)?.chrome === 'framed') {
      out.push({ id: node.id, panel: node.panel, collapsed: node.collapsed === true })
    }
    return out
  }
  if (node.kind === 'split') node.children.forEach((c) => collectFramedLeaves(c.node, out))
  return out
}
