// Pure and idempotent. The regions and their rules are in doc/main/app/frontend/state.md.
import { getPanelMeta } from './panelMeta'
import type { PanelId, SplitSide } from './context'
import type { MobileDock } from './panelMeta'
import type {
  LayoutNode, LeafNode, SplitChild, SplitNode, TabsNode, GroupTab, EditorGroupTab, TerminalGroupTab, EditorView,
  SplitAxis, PanelState, WorkspacePanelLayout, PreviewMode, EditorTabView,
} from '../hooks/workspaceTypes'
import { parseDiffTab, isFileTab, TASKS_INSTANCE_ID } from '../hooks/workspaceTypes'

/** Every registered panel id. Existence + the per-panel min size (read from
 *  `panelMeta`) are validated against this set. `editor`/`terminal`/`tasks` are
 *  registry body ids (a group tab renders one), NOT dock leaves. */
export const PANEL_IDS: readonly PanelId[] = [
  'projects', 'files', 'changes', 'sessions', 'editor', 'terminal', 'tasks',
]

const PANEL_ID_SET: ReadonlySet<string> = new Set(PANEL_IDS)

export function isPanelId(value: unknown): value is PanelId {
  return typeof value === 'string' && PANEL_ID_SET.has(value)
}

export const DOCK_PANELS: ReadonlySet<PanelId> = new Set<PanelId>([
  'projects', 'files', 'changes', 'sessions',
])

export const isDockPanel = (panel: PanelId): boolean => DOCK_PANELS.has(panel)

export const MOBILE_DOCKS: readonly MobileDock[] = ['browse', 'editor', 'tasks', 'terminal']

const MOBILE_DOCK_SET: ReadonlySet<string> = new Set(MOBILE_DOCKS)

export function isMobileDock(value: unknown): value is MobileDock {
  return typeof value === 'string' && MOBILE_DOCK_SET.has(value)
}

export const DEFAULT_MIN_SIZE: { width: number; height: number } = { width: 120, height: 80 }

export const EDITOR_SPLIT_RANGE: { min: number; max: number } = { min: 20, max: 80 }

export const DEFAULT_MOBILE_DOCK: MobileDock = 'browse'

function leaf(panel: PanelId): LeafNode {
  return { kind: 'leaf', id: panel, panel }
}

function emptyGroup(id: string): TabsNode {
  return { kind: 'tabs', id, tabs: [], activeTab: '' }
}

export function defaultDesktopTree(): LayoutNode {
  return {
    kind: 'split',
    id: 'root',
    axis: 'row',
    children: [
      {
        basis: 220,
        node: {
          kind: 'split',
          id: 'dock',
          axis: 'col',
          children: [
            { basis: 120, node: leaf('projects') },
            { grow: true, node: leaf('files') },
            { basis: 150, node: leaf('changes') },
          ],
        },
      },
      { grow: true, node: emptyGroup('group:1') },
      { basis: 280, node: leaf('sessions') },
    ],
  }
}

export function defaultPanelState(): PanelState {
  return {
    files: { mode: 'tree' },
  }
}

export const DEFAULT_TAB_VIEW: EditorTabView = {
  previewMode: 'edit',
  splitDirection: 'horizontal',
  splitSize: 50,
}

export function editorTabView(tab: GroupTab | null): EditorTabView {
  if (!tab || tab.kind !== 'editor') return DEFAULT_TAB_VIEW
  return {
    previewMode: tab.previewMode ?? DEFAULT_TAB_VIEW.previewMode,
    splitDirection: tab.splitDirection ?? DEFAULT_TAB_VIEW.splitDirection,
    splitSize: tab.splitSize ?? DEFAULT_TAB_VIEW.splitSize,
  }
}

export function defaultWorkspacePanelLayout(): WorkspacePanelLayout {
  return {
    version: 1,
    desktop: defaultDesktopTree(),
    mobile: { activeDock: DEFAULT_MOBILE_DOCK },
    panelState: defaultPanelState(),
  }
}

export function eachGroup(node: LayoutNode, cb: (group: TabsNode) => void): void {
  if (node.kind === 'tabs') cb(node)
  else if (node.kind === 'split') for (const c of node.children) eachGroup(c.node, cb)
}

/** The groups on the desktop, without those of a hidden sidebar. */
export function shownGroups(node: LayoutNode): TabsNode[] {
  if (node.kind === 'tabs') return [node]
  return node.kind === 'split' ? visibleChildren(node.children).flatMap((c) => shownGroups(c.node)) : []
}

export function collectIds(node: LayoutNode, out: Set<string> = new Set()): Set<string> {
  if (node.kind === 'leaf') out.add(node.id)
  else if (node.kind === 'tabs') {
    out.add(node.id)
    for (const t of node.tabs) out.add(t.instanceId)
  } else for (const c of node.children) collectIds(c.node, out)
  return out
}

export function freshId(used: ReadonlySet<string>, kind: string, start = 1): string {
  let n = start
  while (used.has(`${kind}:${n}`)) n++
  return `${kind}:${n}`
}

export function newInstanceId(tree: LayoutNode, panel: 'editor' | 'terminal'): string {
  const ids = collectIds(tree)
  if (!ids.has(panel)) return panel
  return freshId(ids, panel, 2)
}

export function firstGroupId(node: LayoutNode): string | null {
  if (node.kind === 'tabs') return node.id
  if (node.kind === 'split') {
    for (const c of node.children) {
      const hit = firstGroupId(c.node)
      if (hit) return hit
    }
  }
  return null
}

export function groupCount(node: LayoutNode): number {
  let n = 0
  eachGroup(node, () => { n++ })
  return n
}

export function groupOf(tree: LayoutNode, instanceId: string): string | null {
  let found: string | null = null
  eachGroup(tree, (g) => {
    if (!found && g.tabs.some((t) => t.instanceId === instanceId)) found = g.id
  })
  return found
}

export function tabsInGroup(tree: LayoutNode, groupId: string): GroupTab[] {
  let tabs: GroupTab[] = []
  eachGroup(tree, (g) => { if (g.id === groupId) tabs = g.tabs })
  return tabs
}

export const editorTabsInGroup = (tree: LayoutNode, groupId: string): EditorGroupTab[] =>
  tabsInGroup(tree, groupId).filter((t): t is EditorGroupTab => t.kind === 'editor')

export const terminalTabsInGroup = (tree: LayoutNode, groupId: string): TerminalGroupTab[] =>
  tabsInGroup(tree, groupId).filter((t): t is TerminalGroupTab => t.kind === 'terminal')

/** A new tab for the session of a body takes over its `key`. `tab` is null for a parked terminal,
 * whose tab went and whose instance id another tab can have now. */
export type GroupBody = { key: string; instanceId: string; kind: GroupTab['kind']; session: string; tab: GroupTab | null }

/** The most recently active first: the active tab, and the last terminals, because a new one
 * needs a WebSocket and a tmux attach. A terminal whose tab went stays too, unless its session
 * has a tab again. */
export function groupBodies(
  tabs: GroupTab[], activeTab: string, bindings: Record<string, string>, last: GroupBody[], cap: number,
): GroupBody[] {
  const sessionOf = (tab: GroupTab) => (tab.kind === 'terminal' ? bindings[tab.instanceId] ?? '' : '')
  const isBound = new Set(Object.values(bindings))
  const kept = last.flatMap((body): GroupBody[] => {
    const tab = body.tab && tabs.find((t) => t.instanceId === body.instanceId && t.kind === body.kind)
    if (tab) return [{ ...body, tab, session: sessionOf(tab) }]
    return body.session && !isBound.has(body.session) ? [{ ...body, tab: null }] : []
  })
  const show = (tab: GroupTab): GroupBody => {
    const session = sessionOf(tab)
    const own = kept.find((body) => body.tab === tab)
    if (own) return own
    const { instanceId, kind } = tab
    const parked = session ? last.find((body) => body.session === session && !kept.some(({ key }) => key === body.key)) : undefined
    let key = parked?.key ?? instanceId
    while (!parked && last.some((body) => body.key === key)) key += '+'
    return { key, instanceId, kind, session, tab }
  }
  const activeTabNode = tabs.find((t) => t.instanceId === activeTab)
  const active = activeTabNode && show(activeTabNode)
  const others = kept.filter((body) => body.kind === 'terminal' && body.key !== active?.key)
  return [...(active ? [active] : []), ...others].slice(0, cap)
}

export function tabByInstance(tree: LayoutNode, instanceId: string): GroupTab | null {
  let hit: GroupTab | null = null
  eachGroup(tree, (g) => {
    if (hit) return
    const t = g.tabs.find((x) => x.instanceId === instanceId)
    if (t) hit = t
  })
  return hit
}

export function tabIdToPath(tabId: string): string {
  return parseDiffTab(tabId)?.path ?? tabId
}

export function editorTabPaths(tree: LayoutNode): string[] {
  const seen = new Set<string>()
  const paths: string[] = []
  eachGroup(tree, (g) => {
    for (const t of g.tabs) {
      if (t.kind !== 'editor') continue
      const p = tabIdToPath(t.tabId)
      if (!seen.has(p)) { seen.add(p); paths.push(p) }
    }
  })
  return paths
}

function instancesOfKind(tree: LayoutNode, kind: 'editor' | 'terminal'): string[] {
  const out: string[] = []
  eachGroup(tree, (g) => {
    for (const t of g.tabs) if (t.kind === kind) out.push(t.instanceId)
  })
  return out
}

export const editorInstancesInOrder = (tree: LayoutNode): string[] => instancesOfKind(tree, 'editor')
export const terminalInstancesInOrder = (tree: LayoutNode): string[] => instancesOfKind(tree, 'terminal')

export type Regions = { left: LayoutNode | null; center: LayoutNode | null; right: LayoutNode | null }

/** The sole visible `grow` child with a group, else the child with the most groups (a tie: the
 * middle one), else -1. `regionsOf` and `normalizeRegions` must pick the same center. */
function centerChildIndex(children: SplitChild[]): number {
  const grown = children.filter((c) => c.grow === true && c.hidden !== true)
  if (grown.length === 1) {
    const only = children.indexOf(grown[0])
    if (containsGroup(children[only].node)) return only
  }
  const cand = children
    .map((c, i) => ({ i, n: groupCount(c.node) }))
    .filter((x) => x.n > 0)
  if (cand.length === 0) return -1
  const max = Math.max(...cand.map((x) => x.n))
  const tied = cand.filter((x) => x.n === max)
  return tied[Math.floor((tied.length - 1) / 2)].i
}

export function regionsOf(root: LayoutNode): Regions {
  if (root.kind !== 'split' || root.axis !== 'row') return { left: null, center: root, right: null }
  const idx = centerChildIndex(root.children)
  if (idx === -1) return { left: null, center: null, right: null }
  return {
    left: idx > 0 ? root.children[idx - 1].node : null,
    center: root.children[idx].node,
    right: idx < root.children.length - 1 ? root.children[idx + 1].node : null,
  }
}

export const centerOf = (root: LayoutNode): LayoutNode | null => regionsOf(root).center

export const firstCenterGroupId = (center: LayoutNode | null): string | null =>
  center ? firstGroupId(center) : null

type NormCtx = {
  seenIds: Set<string>
  seenDockTypes: Set<PanelId>
  seenTasks: boolean
  nextId: (kind: string) => string
}

type ChildDraft = {
  node: LayoutNode
  basis: number | undefined
  byHand: boolean
  grow: boolean
  hidden: boolean
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function idOf(raw: unknown, ctx: NormCtx, kind: string): string {
  return typeof raw === 'string' && raw.length > 0 ? raw : ctx.nextId(kind)
}

export function minForChild(node: LayoutNode, axis: SplitAxis): number {
  const fallback = axis === 'row' ? DEFAULT_MIN_SIZE.width : DEFAULT_MIN_SIZE.height
  if (node.kind !== 'leaf') return fallback
  const min = getPanelMeta(node.panel)?.minSize
  if (!min) return fallback
  return axis === 'row' ? min.width : min.height
}

/** Thickness of a resize handle, as `.resize-handle` in index.css. */
export const SPLIT_HANDLE_PX = 2

function visibleChildren(children: SplitChild[]): SplitChild[] {
  return children.filter((c) => c.hidden !== true)
}

function absorberChild(children: SplitChild[]): SplitChild | undefined {
  const visible = visibleChildren(children)
  return visible.find((c) => c.grow === true) ?? visible[visible.length - 1]
}

function actualChildSizes(children: SplitChild[], axis: SplitAxis, containerBasis: number): Map<string, number> {
  const visible = visibleChildren(children)
  const sizes = new Map<string, number>()
  if (!Number.isFinite(containerBasis) || containerBasis <= 0 || visible.length === 0) return sizes
  const absorber = absorberChild(children)
  const available = Math.max(0, containerBasis - Math.max(0, visible.length - 1) * SPLIT_HANDLE_PX)
  let fixedTotal = 0
  for (const child of visible) {
    if (child === absorber) continue
    const size = typeof child.basis === 'number' && Number.isFinite(child.basis)
      ? child.basis
      : minForChild(child.node, axis)
    fixedTotal += size
    sizes.set(child.node.id, size)
  }
  if (absorber) sizes.set(absorber.node.id, Math.max(minForChild(absorber.node, axis), available - fixedTotal))
  return sizes
}

/** Which groups stand beside or above which, without their sizes. */
export function shapeOf(node: LayoutNode | null): string {
  if (node?.kind !== 'split') return node?.id ?? ''
  return `${node.axis}(${node.children.map((c) => shapeOf(c.node)).join()})`
}

const inRun = (node: LayoutNode, axis: SplitAxis): node is SplitNode => node.kind === 'split' && node.axis === axis

const runLength = (node: LayoutNode, axis: SplitAxis): number =>
  inRun(node, axis) ? node.children.reduce((n, c) => n + runLength(c.node, axis), 0) : 1

const runHasDrag = (node: LayoutNode, axis: SplitAxis): boolean =>
  inRun(node, axis) && node.children.some((c) => c.byHand === true || runHasDrag(c.node, axis))

function evenNode(node: LayoutNode, w: number, h: number, runIsEven?: boolean): LayoutNode {
  if (node.kind !== 'split') return node
  const { axis } = node
  const size = axis === 'row' ? w : h
  const even = runIsEven ?? !runHasDrag(node, axis)
  const share = (size + SPLIT_HANDLE_PX) / runLength(node, axis)
  const children = !even ? node.children : node.children.map((c) => (
    c.grow === true ? c : { ...c, basis: Math.max(share * runLength(c.node, axis) - SPLIT_HANDLE_PX, minForChild(c.node, axis)) }
  ))
  const sizes = actualChildSizes(children, axis, size)
  return {
    ...node,
    children: children.map((c) => {
      const own = sizes.get(c.node.id) ?? size
      return { ...c, node: evenNode(c.node, axis === 'row' ? own : w, axis === 'row' ? h : own, inRun(c.node, axis) ? even : undefined) }
    }),
  }
}

/** The groups of the center in one row or column get equal sizes, unless the user dragged a divider
 * there. The splits are nested, so halves would give the fourth group an eighth. */
export function evenCenterGroups(layout: WorkspacePanelLayout): WorkspacePanelLayout {
  const { desktop, refSize } = layout
  const center = centerOf(desktop)
  if (!refSize || center?.kind !== 'split') return layout
  const w = desktop === center || desktop.kind !== 'split' ? refSize.w
    : actualChildSizes(desktop.children, 'row', refSize.w).get(center.id)
  if (w === undefined) return layout
  return withDesktop(layout, replaceNodeById(desktop, center.id, (node) => evenNode(node, w, refSize.h)))
}

function scaleNodeAlongAxis(node: LayoutNode, axis: SplitAxis, fromBasis: number, toBasis: number): LayoutNode {
  if (
    node.kind !== 'split'
    || !Number.isFinite(fromBasis) || !Number.isFinite(toBasis)
    || fromBasis <= 0 || toBasis <= 0
    || Math.abs(fromBasis - toBasis) < 0.5
  ) return node

  if (node.axis !== axis) {
    return {
      ...node,
      children: node.children.map((c) => ({ ...c, node: scaleNodeAlongAxis(c.node, axis, fromBasis, toBasis) })),
    }
  }

  const visible = visibleChildren(node.children)
  const absorber = absorberChild(node.children)
  const handleBasis = Math.max(0, visible.length - 1) * SPLIT_HANDLE_PX
  const fromAvailable = Math.max(0, fromBasis - handleBasis)
  const toAvailable = Math.max(0, toBasis - handleBasis)
  const ratio = fromAvailable > 0 ? toAvailable / fromAvailable : 1
  const beforeSizes = actualChildSizes(node.children, node.axis, fromBasis)

  const resized = node.children.map((child) => {
    if (
      child.hidden === true
      || child === absorber
      || typeof child.basis !== 'number'
      || !Number.isFinite(child.basis)
    ) return child
    const oldSize = beforeSizes.get(child.node.id) ?? child.basis
    return { ...child, basis: Math.max(oldSize * ratio, minForChild(child.node, node.axis)) }
  })
  const afterSizes = actualChildSizes(resized, node.axis, toBasis)
  return {
    ...node,
    children: resized.map((child) => {
      const from = beforeSizes.get(child.node.id)
      const to = afterSizes.get(child.node.id)
      return from !== undefined && to !== undefined
        ? { ...child, node: scaleNodeAlongAxis(child.node, axis, from, to) }
        : child
    }),
  }
}

/** Also the hidden children: a hidden sidebar must have its share when it is shown again. */
function scaleFixedBases(node: LayoutNode, axis: SplitAxis, ratio: number): LayoutNode {
  if (node.kind !== 'split') return node
  return {
    ...node,
    children: node.children.map((c) => {
      const scaled = scaleFixedBases(c.node, axis, ratio)
      const basis = c.basis
      if (node.axis === axis && c.grow !== true && typeof basis === 'number' && Number.isFinite(basis)) {
        return { ...c, node: scaled, basis: Math.max(basis * ratio, minForChild(c.node, axis)) }
      }
      return { ...c, node: scaled }
    }),
  }
}

/** A sidebar stops at its least width, so the center gets another ratio than the window. Its groups
 * share that, or the one that grows pays alone. */
function withCenterInProportion(before: LayoutNode, scaled: LayoutNode, fromW: number, toW: number): LayoutNode {
  const center = centerOf(before)
  if (!center || before === center || before.kind !== 'split' || scaled.kind !== 'split') return scaled
  const from = actualChildSizes(before.children, 'row', fromW).get(center.id)
  const to = actualChildSizes(scaled.children, 'row', toW).get(center.id)
  if (from === undefined || to === undefined) return scaled
  return replaceNodeById(scaled, center.id, () => scaleNodeAlongAxis(center, 'row', from, to))
}

/** The first call without `refSize` adopts `(w, h)` and scales nothing. */
export function relayoutToViewport(layout: WorkspacePanelLayout, w: number, h: number): WorkspacePanelLayout {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return layout
  const ref = layout.refSize
  if (!ref) return { ...layout, refSize: { w, h } }
  if (w === ref.w && h === ref.h) return layout
  let tree = layout.desktop
  if (w !== ref.w) tree = withCenterInProportion(layout.desktop, scaleFixedBases(tree, 'row', w / ref.w), ref.w, w)
  if (h !== ref.h) tree = scaleFixedBases(tree, 'col', h / ref.h)
  return { ...layout, desktop: tree, refSize: { w, h } }
}

function clampBasis(raw: unknown, node: LayoutNode, axis: SplitAxis): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined
  return Math.max(raw, minForChild(node, axis))
}

function normalizeLeaf(raw: Record<string, unknown>, ctx: NormCtx): LeafNode | null {
  const panel = raw.panel
  if (!isPanelId(panel) || !isDockPanel(panel)) return null
  if (ctx.seenDockTypes.has(panel)) return null
  let id = idOf(raw.id, ctx, 'leaf')
  if (ctx.seenIds.has(id)) id = freshId(ctx.seenIds, 'leaf')
  ctx.seenIds.add(id)
  ctx.seenDockTypes.add(panel)
  const node: LeafNode = { kind: 'leaf', id, panel }
  if (raw.collapsed === true) node.collapsed = true
  return node
}

function isGroupTabKind(value: unknown): value is GroupTab['kind'] {
  return value === 'editor' || value === 'terminal' || value === 'tasks'
}

function normalizeTab(raw: unknown, ctx: NormCtx): GroupTab | null {
  const r = asRecord(raw)
  if (!isGroupTabKind(r.kind)) return null
  if (r.kind === 'tasks') {
    if (ctx.seenTasks) return null
    ctx.seenTasks = true
    ctx.seenIds.add(TASKS_INSTANCE_ID)
    return { instanceId: TASKS_INSTANCE_ID, kind: 'tasks' }
  }
  let instanceId = idOf(r.instanceId, ctx, r.kind)
  if (ctx.seenIds.has(instanceId)) instanceId = freshId(ctx.seenIds, r.kind, 2)
  if (r.kind === 'terminal') {
    ctx.seenIds.add(instanceId)
    const tab: GroupTab = { instanceId, kind: 'terminal' }
    if (r.preview === true) tab.preview = true
    return tab
  }
  if (typeof r.tabId !== 'string' || r.tabId.length === 0) return null
  ctx.seenIds.add(instanceId)
  const tab: GroupTab = { instanceId, kind: 'editor', tabId: r.tabId }
  if (r.preview === true) tab.preview = true
  if (r.pinned === true) tab.pinned = true
  if (isPreviewMode(r.previewMode) && r.previewMode !== 'edit') tab.previewMode = r.previewMode
  if (r.splitDirection === 'vertical') tab.splitDirection = 'vertical'
  if (
    typeof r.splitSize === 'number' && Number.isFinite(r.splitSize)
    && r.splitSize >= EDITOR_SPLIT_RANGE.min && r.splitSize <= EDITOR_SPLIT_RANGE.max
    && r.splitSize !== DEFAULT_TAB_VIEW.splitSize
  ) tab.splitSize = r.splitSize
  return tab
}

/** Never collapse an empty group: it is a valid, persisted node. */
function normalizeGroup(raw: Record<string, unknown>, ctx: NormCtx): TabsNode {
  let id = idOf(raw.id, ctx, 'group')
  if (ctx.seenIds.has(id)) id = freshId(ctx.seenIds, 'group')
  ctx.seenIds.add(id)

  const rawTabs = Array.isArray(raw.tabs) ? raw.tabs : []
  const tabs: GroupTab[] = []
  const remap = new Map<string, string>()
  let previewSeen = false
  for (const rawTab of rawTabs) {
    const oldInstanceId = asRecord(rawTab).instanceId
    const tab = normalizeTab(rawTab, ctx)
    if (!tab) continue
    if (tab.kind !== 'tasks' && tab.preview) {
      if (previewSeen) delete tab.preview
      else previewSeen = true
    }
    if (typeof oldInstanceId === 'string' && !remap.has(oldInstanceId)) remap.set(oldInstanceId, tab.instanceId)
    tabs.push(tab)
  }

  const rawActive = typeof raw.activeTab === 'string' ? raw.activeTab : ''
  const mappedActive = remap.get(rawActive)
  const activeTab = mappedActive && tabs.some((t) => t.instanceId === mappedActive)
    ? mappedActive
    : (tabs[0]?.instanceId ?? '')
  return { kind: 'tabs', id, tabs, activeTab }
}

function toSplitChild(draft: ChildDraft): SplitChild {
  const child: SplitChild = { node: draft.node }
  if (draft.basis !== undefined) child.basis = draft.basis
  if (draft.byHand) child.byHand = true
  if (draft.grow) child.grow = true
  if (draft.hidden) child.hidden = true
  return child
}

function normalizeSplit(raw: Record<string, unknown>, ctx: NormCtx): LayoutNode | null {
  const axis: SplitAxis = raw.axis === 'col' ? 'col' : 'row'
  const rawChildren = Array.isArray(raw.children) ? raw.children : []
  const drafts: ChildDraft[] = []
  for (const rawChild of rawChildren) {
    const childRaw = asRecord(rawChild)
    const node = normalizeNode(childRaw.node, ctx)
    if (!node) continue
    drafts.push({
      node,
      basis: clampBasis(childRaw.basis, node, axis),
      byHand: childRaw.byHand === true,
      grow: childRaw.grow === true,
      hidden: childRaw.hidden === true,
    })
  }
  if (drafts.length === 0) return null
  if (drafts.every((d) => d.hidden)) drafts[drafts.length - 1].hidden = false
  let hasGrow = false
  for (const d of drafts) {
    if (d.hidden || !d.grow) continue
    if (hasGrow) d.grow = false
    else hasGrow = true
  }
  if (drafts.length === 1) return drafts[0].node
  return {
    kind: 'split',
    id: idOf(raw.id, ctx, 'split'),
    axis,
    children: drafts.map(toSplitChild),
  }
}

function normalizeNode(input: unknown, ctx: NormCtx): LayoutNode | null {
  const raw = asRecord(input)
  switch (raw.kind) {
    case 'leaf': return normalizeLeaf(raw, ctx)
    case 'split': return normalizeSplit(raw, ctx)
    case 'tabs': return normalizeGroup(raw, ctx)
    default: return null
  }
}

function collectNodeIds(node: LayoutNode, out: Set<string>): Set<string> {
  out.add(node.id)
  if (node.kind === 'split') for (const c of node.children) collectNodeIds(c.node, out)
  return out
}

function groupNodesOf(node: LayoutNode): TabsNode[] {
  const out: TabsNode[] = []
  eachGroup(node, (g) => out.push(g))
  return out
}

function pruneNodes(
  node: LayoutNode, take: (n: LayoutNode) => boolean,
): { kept: LayoutNode | null; taken: LayoutNode[] } {
  if (node.kind === 'split') {
    const taken: LayoutNode[] = []
    const children: SplitChild[] = []
    for (const c of node.children) {
      const res = pruneNodes(c.node, take)
      taken.push(...res.taken)
      if (res.kept) children.push({ ...c, node: res.kept })
    }
    if (children.length === 0) return { kept: null, taken }
    if (children.length === 1) return { kept: children[0].node, taken }
    return { kept: { ...node, children }, taken }
  }
  return take(node) ? { kept: null, taken: [node] } : { kept: node, taken: [] }
}

function enforceSinglePreview(tabs: GroupTab[]): GroupTab[] {
  let seen = false
  return tabs.map((t) => {
    if (t.kind === 'tasks' || !t.preview) return t
    if (seen) { const { preview: _preview, ...rest } = t; return rest as GroupTab }
    seen = true
    return t
  })
}

function mergeTabsIntoFirst(groups: TabsNode[]): TabsNode {
  const tabs = enforceSinglePreview(groups.flatMap((g) => g.tabs))
  const first = groups[0]
  const activeTab = tabs.some((t) => t.instanceId === first.activeTab)
    ? first.activeTab
    : (tabs[0]?.instanceId ?? '')
  return { kind: 'tabs', id: first.id, tabs, activeTab }
}

function replaceGroupNode(node: LayoutNode, id: string, replacement: TabsNode): LayoutNode {
  if (node.kind === 'tabs') return node.id === id ? replacement : node
  if (node.kind === 'split') {
    return { ...node, children: node.children.map((c) => ({ ...c, node: replaceGroupNode(c.node, id, replacement) })) }
  }
  return node
}

function sidebarChild(node: LayoutNode, meta: SplitChild): SplitChild {
  const child: SplitChild = { node }
  if (meta.basis !== undefined) child.basis = meta.basis
  if (meta.byHand) child.byHand = true
  if (meta.hidden) child.hidden = true
  return child
}

/** The last child of an all-hidden stack is shown, as in `normalizeSplit`. Else the next pass
 * changes the tree again. */
function foldSidebar(items: SplitChild[], mint: (kind: string) => string): SplitChild | null {
  if (items.length === 0) return null
  if (items.length === 1) return items[0]
  const children = items.every((c) => c.hidden === true)
    ? items.map((c, i) => (i === items.length - 1 ? withChildHidden(c, false) : c))
    : items
  return { node: { kind: 'split', id: mint('col'), axis: 'col', children } }
}

export function normalizeRegions(root: LayoutNode): LayoutNode {
  const used = collectNodeIds(root, new Set<string>())
  const mint = (kind: string): string => { const id = freshId(used, kind); used.add(id); return id }

  // The fixed id 'root' gives the same id when a bare center is wrapped again.
  let rowId: string
  if (root.kind === 'split' && root.axis === 'row') rowId = root.id
  else if (used.has('root')) rowId = mint('split')
  else { used.add('root'); rowId = 'root' }
  const rowChildren: SplitChild[] = root.kind === 'split' && root.axis === 'row'
    ? root.children
    : [{ grow: true, node: root }]

  const centerIdx = centerChildIndex(rowChildren)
  const centerNode = centerIdx === -1 ? emptyGroup(mint('group')) : rowChildren[centerIdx].node
  const preChildren = centerIdx === -1 ? rowChildren : rowChildren.slice(0, centerIdx)
  const postChildren = centerIdx === -1 ? [] : rowChildren.slice(centerIdx + 1)

  const { kept: centerCore, taken: centerDocks } = pruneNodes(centerNode, (n) => n.kind === 'leaf')

  const leftItems: SplitChild[] = []
  const relocated: TabsNode[] = []
  for (const c of preChildren) {
    const { kept, taken } = pruneNodes(c.node, (n) => n.kind === 'tabs')
    for (const t of taken) relocated.push(t as TabsNode)
    if (kept) leftItems.push(sidebarChild(kept, c))
  }
  for (const dock of centerDocks) leftItems.push({ node: dock })

  const core = centerCore ?? emptyGroup(mint('group'))
  const centerFinal: LayoutNode = relocated.length === 0
    ? core
    : {
      kind: 'split', id: mint('split'), axis: 'row',
      children: [{ grow: true, node: core }, ...relocated.map((g) => ({ node: g }))],
    }

  let rightItems: SplitChild[] = postChildren.map((c) => sidebarChild(c.node, c))
  const rightGroups = rightItems.flatMap((c) => groupNodesOf(c.node))
  if (rightGroups.length > 1) {
    const merged = mergeTabsIntoFirst(rightGroups)
    const removeIds = new Set(rightGroups.slice(1).map((g) => g.id))
    rightItems = rightItems
      .map((c) => {
        const node = pruneNodes(replaceGroupNode(c.node, merged.id, merged), (n) => n.kind === 'tabs' && removeIds.has(n.id)).kept
        return node ? { ...c, node } : null
      })
      .filter((c): c is SplitChild => c !== null)
  }

  const children: SplitChild[] = []
  const left = foldSidebar(leftItems, mint)
  if (left) children.push(left)
  children.push({ grow: true, node: centerFinal })
  const right = foldSidebar(rightItems, mint)
  if (right) children.push(right)
  return { kind: 'split', id: rowId, axis: 'row', children }
}

export function normalizeDesktopTree(input: unknown): LayoutNode {
  let counter = 0
  const ctx: NormCtx = {
    // Reserved first, so that no other node of a corrupt blob can take the id of the tasks tab.
    seenIds: new Set<string>([TASKS_INSTANCE_ID]),
    seenDockTypes: new Set<PanelId>(),
    seenTasks: false,
    nextId: (kind: string): string => `${kind}-${counter++}`,
  }
  return normalizeRegions(normalizeNode(input, ctx) ?? defaultDesktopTree())
}

function isPreviewMode(value: unknown): value is PreviewMode {
  return value === 'edit' || value === 'preview' || value === 'split'
}

function normalizePanelState(input: unknown): PanelState {
  const raw = asRecord(input)
  const files = asRecord(raw.files)
  const state: PanelState = {
    files: { mode: files.mode === 'search' ? 'search' : 'tree' },
  }
  if (raw.separateKinds === true) state.separateKinds = true
  return state
}

function normalizeRefSize(raw: unknown): { w: number; h: number } | undefined {
  const r = asRecord(raw)
  const { w, h } = r
  if (typeof w === 'number' && typeof h === 'number' && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    return { w, h }
  }
  return undefined
}

export function normalizeLayout(input: unknown): WorkspacePanelLayout {
  const raw = asRecord(input)
  const mobile = asRecord(raw.mobile)
  const layout: WorkspacePanelLayout = {
    version: 1,
    desktop: normalizeDesktopTree(raw.desktop),
    mobile: { activeDock: isMobileDock(mobile.activeDock) ? mobile.activeDock : DEFAULT_MOBILE_DOCK },
    panelState: normalizePanelState(raw.panelState),
  }
  const refSize = normalizeRefSize(raw.refSize)
  if (refSize) layout.refSize = refSize
  return layout
}

function withDesktop(layout: WorkspacePanelLayout, desktop: LayoutNode): WorkspacePanelLayout {
  return { ...layout, desktop: normalizeDesktopTree(desktop) }
}

function mapLeafOf(
  node: LayoutNode, panel: PanelId, fn: (leaf: LeafNode) => LayoutNode,
): LayoutNode {
  if (node.kind === 'leaf') return node.panel === panel ? fn(node) : node
  if (node.kind === 'split') {
    return { ...node, children: node.children.map((c) => ({ ...c, node: mapLeafOf(c.node, panel, fn) })) }
  }
  return node
}

function mapSplitOf(
  node: LayoutNode, splitId: string,
  fn: (axis: SplitAxis, children: SplitChild[]) => SplitChild[],
): LayoutNode {
  if (node.kind !== 'split') return node
  const children = node.children.map((c) => ({ ...c, node: mapSplitOf(c.node, splitId, fn) }))
  return { ...node, children: node.id === splitId ? fn(node.axis, children) : children }
}

function mapTabsNode(node: LayoutNode, groupId: string, fn: (group: TabsNode) => TabsNode): LayoutNode {
  if (node.kind === 'tabs') return node.id === groupId ? fn(node) : node
  if (node.kind === 'split') {
    return { ...node, children: node.children.map((c) => ({ ...c, node: mapTabsNode(c.node, groupId, fn) })) }
  }
  return node
}

/** No-op when the group id is absent. */
export function mapGroup(
  layout: WorkspacePanelLayout, groupId: string, fn: (group: TabsNode) => TabsNode,
): WorkspacePanelLayout {
  return withDesktop(layout, mapTabsNode(layout.desktop, groupId, fn))
}

export function collapsePanel(
  layout: WorkspacePanelLayout, panel: PanelId, collapsed: boolean,
): WorkspacePanelLayout {
  const desktop = mapLeafOf(layout.desktop, panel, (target) => {
    const next: LeafNode = { kind: 'leaf', id: target.id, panel: target.panel }
    if (collapsed) next.collapsed = true
    return next
  })
  return withDesktop(layout, desktop)
}

export type ResizeSplitOptions = {
  counter?: { childId: string; basis: number }
  containerBasis?: number
}

export function resizeSplitChild(
  layout: WorkspacePanelLayout, splitId: string, childId: string, basis: number, options: ResizeSplitOptions = {},
): WorkspacePanelLayout {
  if (!Number.isFinite(basis)) return layout
  if (options.counter && !Number.isFinite(options.counter.basis)) return layout
  const desktop = mapSplitOf(layout.desktop, splitId, (axis, children) => {
    const updates = new Map<string, number>([[childId, basis]])
    if (options.counter) updates.set(options.counter.childId, options.counter.basis)
    const resized = children.map((c) => {
      const next = updates.get(c.node.id)
      return next === undefined ? c : { ...c, basis: Math.max(next, minForChild(c.node, axis)), byHand: true }
    })
    const containerBasis = options.containerBasis
    if (typeof containerBasis !== 'number' || !Number.isFinite(containerBasis) || containerBasis <= 0) {
      return resized
    }
    const beforeSizes = actualChildSizes(children, axis, containerBasis)
    const afterSizes = actualChildSizes(resized, axis, containerBasis)
    return resized.map((child) => {
      const from = beforeSizes.get(child.node.id)
      const to = afterSizes.get(child.node.id)
      return from !== undefined && to !== undefined
        ? { ...child, node: scaleNodeAlongAxis(child.node, axis, from, to) }
        : child
    })
  })
  return withDesktop(layout, desktop)
}

/** Only for the render: about half of the column for Changes, unless the user gave it a size. */
export function withRoomForChanges({ desktop, refSize }: WorkspacePanelLayout): LayoutNode {
  const height = refSize?.h
  if (!height) return desktop
  const grow = (node: LayoutNode): LayoutNode => {
    if (node.kind !== 'split') return node
    const children = node.children.map(c => ({ ...c, node: grow(c.node) }))
    const at = children.findIndex(({ node: child }) => child.kind === 'leaf' && child.panel === 'changes')
    const changes = children[at]
    if (node.axis !== 'col' || !changes || changes.byHand || changes.grow) return { ...node, children }
    const others = visibleChildren(children).filter(c => c !== changes)
      .reduce((sum, c) => sum + (c.grow ? minForChild(c.node, 'col') : c.basis ?? minForChild(c.node, 'col')) + SPLIT_HANDLE_PX, 0)
    const basis = Math.max(changes.basis ?? 0, Math.min(height / 2, height - others))
    return { ...node, children: children.map(c => (c === changes ? { ...c, basis } : c)) }
  }
  return grow(desktop)
}

function containsGroup(node: LayoutNode): boolean {
  if (node.kind === 'tabs') return true
  if (node.kind === 'split') return node.children.some((c) => containsGroup(c.node))
  return false
}

/** The center scales as a whole, or one neighbour takes all of the width. Without `rootBasis` the
 * bases stay. */
function withSidebarHidden(
  root: SplitNode, center: number, target: number, hidden: boolean, rootBasis?: number,
): SplitChild[] {
  const flipped = root.children.map((c, i) => (i === target ? withChildHidden(c, hidden) : c))
  if (typeof rootBasis !== 'number' || !Number.isFinite(rootBasis) || rootBasis <= 0) return flipped
  const centerId = flipped[center].node.id
  const fromW = actualChildSizes(root.children, 'row', rootBasis).get(centerId)
  const toW = actualChildSizes(flipped, 'row', rootBasis).get(centerId)
  if (fromW === undefined || toW === undefined) return flipped
  return flipped.map((c, i) => (i === center ? { ...c, node: scaleNodeAlongAxis(c.node, 'row', fromW, toW) } : c))
}

/** The inverse of the flat flags: an absent sidebar is false too. */
export function sidebarVisibility(desktop: LayoutNode): { left: boolean; right: boolean } {
  if (desktop.kind !== 'split') return { left: false, right: false }
  const center = centerChildIndex(desktop.children)
  if (center === -1) return { left: false, right: false }
  const visibleAt = (i: number): boolean =>
    i >= 0 && i < desktop.children.length && desktop.children[i].hidden !== true
  return { left: visibleAt(center - 1), right: visibleAt(center + 1) }
}

function withChildHidden(child: SplitChild, hidden: boolean): SplitChild {
  if (hidden) return { ...child, hidden: true }
  if (child.hidden === undefined) return child
  const { hidden: _hidden, ...rest } = child
  return rest
}

/** Returns the SAME layout when nothing changes, so that the provider can bail out. */
function setRootEdgeVisible(
  layout: WorkspacePanelLayout, side: 'dock' | 'activity', visible: boolean, rootBasis?: number,
): WorkspacePanelLayout {
  const root = layout.desktop
  if (root.kind !== 'split') return layout
  const center = centerChildIndex(root.children)
  if (center === -1) return layout
  const target = side === 'dock' ? center - 1 : center + 1
  if (target < 0 || target >= root.children.length) return layout
  if ((root.children[target].hidden === true) === !visible) return layout
  const children = withSidebarHidden(root, center, target, !visible, rootBasis)
  return withDesktop(layout, { ...root, children })
}

export const setDockVisible = (layout: WorkspacePanelLayout, visible: boolean, rootBasis?: number): WorkspacePanelLayout =>
  setRootEdgeVisible(layout, 'dock', visible, rootBasis)

export const setActivityVisible = (layout: WorkspacePanelLayout, visible: boolean, rootBasis?: number): WorkspacePanelLayout =>
  setRootEdgeVisible(layout, 'activity', visible, rootBasis)

/** Returns the SAME layout when already on it. */
export function setActiveDock(layout: WorkspacePanelLayout, dock: MobileDock): WorkspacePanelLayout {
  if (layout.mobile.activeDock === dock) return layout
  return { ...layout, mobile: { activeDock: dock } }
}

export function leafPanelsInOrder(node: LayoutNode, out: PanelId[] = []): PanelId[] {
  if (node.kind === 'leaf') out.push(node.panel)
  else if (node.kind === 'split') {
    for (const child of node.children) {
      if (child.hidden !== true) leafPanelsInOrder(child.node, out)
    }
  }
  return out
}

export function hasLeafPanel(node: LayoutNode, panel: PanelId): boolean {
  if (node.kind === 'leaf') return node.panel === panel
  if (node.kind === 'split') return node.children.some((c) => hasLeafPanel(c.node, panel))
  return false
}

function replaceLeaf(
  node: LayoutNode, target: PanelId, fn: (leaf: LeafNode) => LayoutNode,
): LayoutNode {
  if (node.kind === 'leaf') return node.panel === target ? fn(node) : node
  if (node.kind === 'split') {
    return { ...node, children: node.children.map((c) => ({ ...c, node: replaceLeaf(c.node, target, fn) })) }
  }
  return node
}

export const DEFAULT_SPLIT_BASIS: { row: number; col: number } = { row: 240, col: 180 }

export function resetLayout(layout?: WorkspacePanelLayout): WorkspacePanelLayout {
  const base = defaultWorkspacePanelLayout()
  return layout ? { ...base, panelState: layout.panelState } : base
}

export type LeafPlacement = { targetId: string; side: SplitSide }

function replaceNodeById(
  node: LayoutNode, id: string, fn: (n: LayoutNode) => LayoutNode,
): LayoutNode {
  if (node.id === id) return fn(node)
  if (node.kind === 'split') {
    return { ...node, children: node.children.map((c) => ({ ...c, node: replaceNodeById(c.node, id, fn) })) }
  }
  return node
}

function hasNodeId(node: LayoutNode, id: string): boolean {
  if (node.id === id) return true
  if (node.kind === 'split') return node.children.some((c) => hasNodeId(c.node, id))
  return false
}

function insertBesideNodeById(
  tree: LayoutNode, targetNodeId: string, inserted: SplitChild, side: SplitSide, splitId: string,
): LayoutNode {
  const axis: SplitAxis = side === 'left' || side === 'right' ? 'row' : 'col'
  const before = side === 'left' || side === 'above'
  return replaceNodeById(tree, targetNodeId, (target) => ({
    kind: 'split',
    id: splitId,
    axis,
    children: before ? [inserted, { grow: true, node: target }] : [{ grow: true, node: target }, inserted],
  }))
}

/** Null when the parent has another axis. A flat splice keeps the basis of each sibling: a
 * reorder in a sidebar changes the order, not the sizes. */
function insertLeafAsSibling(
  node: LayoutNode, targetNodeId: string, inserted: SplitChild, axis: SplitAxis, before: boolean,
): LayoutNode | null {
  if (node.kind !== 'split') return null
  const at = node.children.findIndex((c) => c.node.id === targetNodeId)
  if (at !== -1 && node.axis === axis) {
    const idx = before ? at : at + 1
    return { ...node, children: [...node.children.slice(0, idx), inserted, ...node.children.slice(idx)] }
  }
  for (let i = 0; i < node.children.length; i++) {
    const next = insertLeafAsSibling(node.children[i].node, targetNodeId, inserted, axis, before)
    if (next) {
      const children = [...node.children]
      children[i] = { ...children[i], node: next }
      return { ...node, children }
    }
  }
  return null
}

/** `basis` is half of the measured source group. The source keeps `grow`, so that the divider can
 * still move. */
export function splitBeside(
  layout: WorkspacePanelLayout, targetGroupId: string, side: SplitSide, newGroupId: string,
  basis?: number,
): WorkspacePanelLayout {
  if (!hasNodeId(layout.desktop, targetGroupId)) return layout
  const axis: SplitAxis = side === 'left' || side === 'right' ? 'row' : 'col'
  const childBasis = typeof basis === 'number' && Number.isFinite(basis) ? basis : DEFAULT_SPLIT_BASIS[axis]
  const inserted: SplitChild = { basis: childBasis, node: emptyGroup(newGroupId) }
  return withDesktop(layout, insertBesideNodeById(layout.desktop, targetGroupId, inserted, side, `split:${newGroupId}`))
}

function detachGroupById(node: LayoutNode, id: string): LayoutNode | null {
  if (node.kind === 'tabs') return node.id === id ? null : node
  if (node.kind === 'leaf') return node
  const children: SplitChild[] = []
  for (const c of node.children) {
    const next = detachGroupById(c.node, id)
    if (next) children.push({ ...c, node: next })
  }
  return children.length > 0 ? { ...node, children } : null
}

function firstGroupExcept(node: LayoutNode, excluded: ReadonlySet<string>): TabsNode | null {
  if (node.kind === 'tabs') return excluded.has(node.id) ? null : node
  if (node.kind === 'split') {
    for (const c of node.children) {
      const hit = firstGroupExcept(c.node, excluded)
      if (hit) return hit
    }
  }
  return null
}

export type CloseGroupOptions = {
  /** Automatic tab moves preserve an empty center so a right-sidebar group is not promoted by accident. */
  preserveLastCenter?: boolean
}

/** The only group remover. The last center group stays, empty. */
export function closeGroup(
  layout: WorkspacePanelLayout, groupId: string, options: CloseGroupOptions = {},
): WorkspacePanelLayout {
  if (!hasNodeId(layout.desktop, groupId)) return layout
  // Else a sidebar group would be promoted into the center.
  const center = centerOf(layout.desktop)
  if (center && hasNodeId(center, groupId) && groupCount(center) === 1 && groupCount(layout.desktop) > 1) {
    const target = findGroup(layout.desktop, groupId)
    if (!options.preserveLastCenter && target?.tabs.length === 0) {
      const replacement = firstGroupExcept(layout.desktop, new Set([groupId]))
      if (replacement) {
        const withoutReplacement = detachGroupById(layout.desktop, replacement.id) ?? layout.desktop
        return withDesktop(layout, mapTabsNode(withoutReplacement, groupId, () => replacement))
      }
    }
    return withDesktop(layout, mapTabsNode(layout.desktop, groupId, (g) => ({ ...g, tabs: [], activeTab: '' })))
  }
  const pruned = detachGroupById(layout.desktop, groupId)
  return ensureCenterGroup({ ...layout, desktop: normalizeDesktopTree(pruned) })
}

function graftGroup(tree: LayoutNode, group: TabsNode): LayoutNode {
  const main: SplitChild = { grow: true, node: group }
  if (tree.kind !== 'split') {
    return { kind: 'split', id: 'root', axis: 'row', children: [{ node: tree }, main] }
  }
  const at = Math.max(0, tree.children.length - 1)
  return { ...tree, children: [...tree.children.slice(0, at), main, ...tree.children.slice(at)] }
}

export function ensureCenterGroup(layout: WorkspacePanelLayout): WorkspacePanelLayout {
  if (firstCenterGroupId(centerOf(layout.desktop))) return layout
  const id = freshId(collectIds(layout.desktop), 'group')
  return withDesktop(layout, graftGroup(layout.desktop, emptyGroup(id)))
}

function detachLeafById(
  node: LayoutNode, id: string,
): { tree: LayoutNode | null; leaf: LeafNode | null; basis: number | undefined } {
  if (node.kind === 'leaf') {
    return node.id === id ? { tree: null, leaf: node, basis: undefined } : { tree: node, leaf: null, basis: undefined }
  }
  if (node.kind === 'split') {
    const children: SplitChild[] = []
    let removed: LeafNode | null = null
    let removedBasis: number | undefined
    for (const c of node.children) {
      const res = detachLeafById(c.node, id)
      if (res.leaf) { removed = res.leaf; removedBasis = res.basis ?? c.basis }
      if (res.tree) children.push({ ...c, node: res.tree })
    }
    return { tree: children.length > 0 ? { ...node, children } : null, leaf: removed, basis: removedBasis }
  }
  return { tree: node, leaf: null, basis: undefined }
}

export function moveLeaf(
  layout: WorkspacePanelLayout, instanceId: string, placement: LeafPlacement,
): WorkspacePanelLayout {
  const { tree, leaf, basis } = detachLeafById(layout.desktop, instanceId)
  if (!leaf) return layout
  const base = tree ?? layout.desktop
  if (!hasNodeId(base, placement.targetId)) return layout
  const axis: SplitAxis = placement.side === 'left' || placement.side === 'right' ? 'row' : 'col'
  const inserted: SplitChild = { basis: basis ?? DEFAULT_SPLIT_BASIS[axis], node: leaf }
  const before = placement.side === 'left' || placement.side === 'above'
  const flat = insertLeafAsSibling(base, placement.targetId, inserted, axis, before)
  return withDesktop(layout, flat ?? insertBesideNodeById(base, placement.targetId, inserted, placement.side, `split:${leaf.id}`))
}

/** Not `moveLeaf` beside the center: `normalizeRegions` moves a dock out of the center to the
 * LEFT, so the right sidebar could never come back. */
export function moveLeafToEdge(
  layout: WorkspacePanelLayout, instanceId: string, side: 'left' | 'right',
): WorkspacePanelLayout {
  const { tree, leaf } = detachLeafById(layout.desktop, instanceId)
  if (!leaf) return layout
  const base = tree ?? layout.desktop
  const inserted: SplitChild = { basis: DEFAULT_SPLIT_BASIS.row, node: leaf }
  if (base.kind !== 'split' || base.axis !== 'row') {
    const children = side === 'left' ? [inserted, { grow: true, node: base }] : [{ grow: true, node: base }, inserted]
    return withDesktop(layout, { kind: 'split', id: 'root', axis: 'row', children })
  }
  const center = centerChildIndex(base.children)
  const at = center === -1
    ? (side === 'left' ? 0 : base.children.length)
    : (side === 'left' ? center : center + 1)
  const children = [...base.children.slice(0, at), inserted, ...base.children.slice(at)]
  return withDesktop(layout, { ...base, children })
}

export function findGroup(tree: LayoutNode, id: string): TabsNode | null {
  let hit: TabsNode | null = null
  eachGroup(tree, (g) => { if (!hit && g.id === id) hit = g })
  return hit
}

export function removeTab(group: TabsNode, instanceId: string): TabsNode {
  const idx = group.tabs.findIndex((t) => t.instanceId === instanceId)
  if (idx === -1) return group
  const tabs = group.tabs.filter((t) => t.instanceId !== instanceId)
  const activeTab = group.activeTab !== instanceId
    ? group.activeTab
    : (tabs[Math.min(idx, tabs.length - 1)]?.instanceId ?? '')
  return { ...group, tabs, activeTab }
}

function insertTab(group: TabsNode, tab: GroupTab, at: number): TabsNode {
  const i = Math.max(0, Math.min(at, group.tabs.length))
  return { ...group, tabs: [...group.tabs.slice(0, i), tab, ...group.tabs.slice(i)], activeTab: tab.instanceId }
}

export function pinned(tab: GroupTab): GroupTab {
  return tab.kind !== 'tasks' && tab.preview ? { ...tab, preview: false } : tab
}

/** One preview for each group: a clean or terminal preview goes, an editor with unsaved text is
 * pinned. */
export function dropOldPreview(
  tabs: GroupTab[], keep: string, protectedPaths: ReadonlySet<string>,
): GroupTab[] {
  const old = tabs.find((t) => t.kind !== 'tasks' && t.preview && t.instanceId !== keep)
  if (!old) return tabs
  const protectedEditor = old.kind === 'editor' && isFileTab(old.tabId) && protectedPaths.has(old.tabId)
  return protectedEditor ? tabs.map((t) => (t === old ? pinned(t) : t)) : tabs.filter((t) => t !== old)
}

/** The same tab object moves, so its binding and buffer stay. A source that is then empty closes. */
export function moveTabBetweenGroups(
  layout: WorkspacePanelLayout, fromGroupId: string, instanceId: string, toGroupId: string, toIndex: number,
  protectedPaths: ReadonlySet<string> = new Set(),
): WorkspacePanelLayout {
  const from = findGroup(layout.desktop, fromGroupId)
  const moved = from?.tabs.find((t) => t.instanceId === instanceId)
  if (!from || !moved || !findGroup(layout.desktop, toGroupId)) return layout

  if (fromGroupId === toGroupId) {
    return mapGroup(layout, toGroupId, (g) => insertTab(removeTab(g, instanceId), moved, toIndex))
  }

  let next = mapGroup(layout, fromGroupId, (g) => removeTab(g, instanceId))
  next = mapGroup(next, toGroupId, (g) => {
    const inserted = insertTab(g, moved, toIndex)
    // Before the normalization, which only clears the flag of the old preview and leaves a stray
    // pinned tab.
    return moved.kind !== 'tasks' && moved.preview ? { ...inserted, tabs: dropOldPreview(inserted.tabs, instanceId, protectedPaths) } : inserted
  })
  if (findGroup(next.desktop, fromGroupId)?.tabs.length === 0) {
    next = closeGroup(next, fromGroupId, { preserveLastCenter: true })
  }
  return next
}

export function mergeGroups(
  layout: WorkspacePanelLayout, srcGroupId: string, dstGroupId: string,
): WorkspacePanelLayout {
  if (srcGroupId === dstGroupId) return layout
  const src = findGroup(layout.desktop, srcGroupId)
  const dst = findGroup(layout.desktop, dstGroupId)
  if (!src || !dst) return layout
  const tabs = enforceSinglePreview([...dst.tabs, ...src.tabs])
  const has = (id: string): boolean => tabs.some((t) => t.instanceId === id)
  const activeTab = (src.activeTab && has(src.activeTab) && src.activeTab)
    || (has(dst.activeTab) && dst.activeTab) || (tabs[0]?.instanceId ?? '')
  const merged: TabsNode = { ...dst, tabs, activeTab }
  const pruned = detachGroupById(replaceGroupNode(layout.desktop, dstGroupId, merged), srcGroupId)
  return withDesktop(layout, pruned ?? layout.desktop)
}

export function moveGroupBeside(
  layout: WorkspacePanelLayout, groupId: string, targetId: string, side: SplitSide,
): WorkspacePanelLayout {
  if (groupId === targetId) return layout
  const group = findGroup(layout.desktop, groupId)
  if (!group) return layout
  const pruned = detachGroupById(layout.desktop, groupId)
  if (!pruned || !hasNodeId(pruned, targetId)) return layout
  const axis: SplitAxis = side === 'left' || side === 'right' ? 'row' : 'col'
  const inserted: SplitChild = { basis: DEFAULT_SPLIT_BASIS[axis], node: group }
  return withDesktop(layout, insertBesideNodeById(pruned, targetId, inserted, side, `split:${group.id}`))
}

function resolveActive(order: string[], mru: readonly string[]): string | null {
  const live = new Set(order)
  for (const id of mru) if (live.has(id)) return id
  return order[0] ?? null
}

export function resolveActiveEditor(tree: LayoutNode, mru: readonly string[]): string | null {
  return resolveActive(editorInstancesInOrder(tree), mru)
}

export function resolveActiveTerminal(tree: LayoutNode, mru: readonly string[]): string | null {
  return resolveActive(terminalInstancesInOrder(tree), mru)
}

export type MigrationResult = { tree: LayoutNode; idMap: Record<string, string> }

/** Fresh ids, or the normalization gives new ones and `idMap` is wrong. */
type Minter = { used: Set<string>; editor: () => string; group: () => string }

function makeMinter(seed: Iterable<string>): Minter {
  const used = new Set<string>(seed)
  return {
    used,
    editor: () => { const id = freshId(used, 'editor'); used.add(id); return id },
    group: () => { const id = freshId(used, 'group'); used.add(id); return id },
  }
}

function getEditorView(views: Record<string, EditorView> | undefined, id: string): EditorView {
  const v = views?.[id]
  return {
    openTabs: Array.isArray(v?.openTabs) ? v!.openTabs : [],
    activeTab: typeof v?.activeTab === 'string' ? v.activeTab : null,
    previewTab: typeof v?.previewTab === 'string' ? v.previewTab : null,
  }
}

function expandEditorView(
  editorId: string, views: Record<string, EditorView> | undefined, minter: Minter, idMap: Record<string, string>,
): TabsNode {
  const view = getEditorView(views, editorId)
  const tabs: GroupTab[] = []
  let activeTab = ''
  for (const tabId of view.openTabs) {
    if (typeof tabId !== 'string' || tabId.length === 0) continue
    const instanceId = minter.editor()
    const tab: GroupTab = { instanceId, kind: 'editor', tabId }
    if (tabId === view.previewTab) tab.preview = true
    if (tabId === view.activeTab) activeTab = instanceId
    tabs.push(tab)
  }
  if (!activeTab && tabs.length > 0) activeTab = tabs[0].instanceId
  idMap[editorId] = activeTab
  return { kind: 'tabs', id: minter.group(), tabs, activeTab }
}

function isGroupShape(node: Record<string, unknown>): boolean {
  return node.kind === 'tabs' && Array.isArray(node.tabs)
}

function collectOldInstanceIds(node: unknown, out: Set<string>): void {
  const raw = asRecord(node)
  if (raw.kind === 'leaf') {
    if ((raw.panel === 'editor' || raw.panel === 'terminal') && typeof raw.id === 'string') out.add(raw.id)
  } else if (raw.kind === 'split' && Array.isArray(raw.children)) {
    for (const c of raw.children) collectOldInstanceIds(asRecord(c).node, out)
  }
}

/** From the layout before the tab groups. A group tree comes back unchanged. The old `tasks` tab
 * is dropped. */
export function migrateTreeToGroups(
  oldNode: unknown, oldViews?: Record<string, EditorView>,
): MigrationResult {
  const idMap: Record<string, string> = {}
  const seed = new Set<string>()
  collectOldInstanceIds(oldNode, seed)
  const minter = makeMinter(seed)
  const dockGrafts: PanelId[] = []

  function transform(input: unknown): LayoutNode | null {
    const raw = asRecord(input)
    if (raw.kind === 'leaf') {
      if (!isPanelId(raw.panel)) return null
      if (raw.panel === 'editor') {
        return expandEditorView(typeof raw.id === 'string' ? raw.id : 'editor', oldViews, minter, idMap)
      }
      if (raw.panel === 'terminal') {
        const instanceId = typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : minter.editor()
        return { kind: 'tabs', id: minter.group(), tabs: [{ instanceId, kind: 'terminal' }], activeTab: instanceId }
      }
      if (!isDockPanel(raw.panel)) return null
      const node: LeafNode = { kind: 'leaf', id: typeof raw.id === 'string' ? raw.id : raw.panel, panel: raw.panel }
      if (raw.collapsed === true) node.collapsed = true
      return node
    }
    if (raw.kind === 'tabs') {
      if (isGroupShape(raw)) {
        return { kind: 'tabs', id: String(raw.id ?? minter.group()), tabs: raw.tabs as GroupTab[], activeTab: typeof raw.activeTab === 'string' ? raw.activeTab : '' }
      }
      const panels = Array.isArray(raw.panels) ? raw.panels.filter(isPanelId) : []
      for (const p of panels) if (isDockPanel(p)) dockGrafts.push(p)
      if (panels.includes('editor')) return expandEditorView('editor', oldViews, minter, idMap)
      return emptyGroup(minter.group())
    }
    if (raw.kind === 'split') {
      const children: SplitChild[] = []
      const rawChildren = Array.isArray(raw.children) ? raw.children : []
      for (const rawChild of rawChildren) {
        const childRaw = asRecord(rawChild)
        const node = transform(childRaw.node)
        if (!node) continue
        const child: SplitChild = { node }
        if (typeof childRaw.basis === 'number') child.basis = childRaw.basis
        if (childRaw.grow === true) child.grow = true
        if (childRaw.hidden === true) child.hidden = true
        children.push(child)
      }
      if (children.length === 0) return null
      return { kind: 'split', id: typeof raw.id === 'string' ? raw.id : minter.group(), axis: raw.axis === 'col' ? 'col' : 'row', children }
    }
    return null
  }

  let tree = transform(oldNode) ?? defaultDesktopTree()
  for (const panel of dockGrafts) {
    if (hasLeafPanel(tree, panel)) continue
    const target = hasLeafPanel(tree, 'files') ? 'files' : (leafPanelsInOrder(tree)[0] ?? null)
    if (!target) continue
    const axis: SplitAxis = 'col'
    const inserted: SplitChild = { basis: DEFAULT_SPLIT_BASIS[axis], node: leaf(panel) }
    tree = replaceLeaf(tree, target, (targetLeaf) => ({
      kind: 'split', id: `split:${panel}`, axis,
      children: [{ grow: true, node: targetLeaf }, inserted],
    }))
  }
  return { tree, idMap }
}

export function mapEditorMru(oldMru: readonly string[] | undefined, idMap: Record<string, string>): string[] {
  if (!Array.isArray(oldMru)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const id of oldMru) {
    const mapped = idMap[id]
    if (mapped && !seen.has(mapped)) { seen.add(mapped); out.push(mapped) }
  }
  return out
}
