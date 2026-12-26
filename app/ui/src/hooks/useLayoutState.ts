// The tree is the authority for group order, active tabs and editor tabs. -> See:
// doc/main/app/frontend/state.md
import { useReducer, useState, useCallback, useRef, useEffect, type MutableRefObject } from 'react'
import {
  type WorkspaceLayout,
  type WorkspacePanelLayout,
  type PersistedState,
  type FocusedPane,
  type GroupTab,
  type EditorTabView,
  type LayoutNode,
  type TabsNode,
  diffTabId,
  parseDiffTab,
  TASKS_INSTANCE_ID,
} from './workspaceTypes'
import type { MobilePane } from './workspaceTypes'
import type { FocusTarget, SplitSide, GroupPlacement } from '../workspace/context'
import {
  normalizeDesktopTree,
  splitBeside,
  shapeOf,
  evenCenterGroups,
  closeGroup as closeGroupNode,
  ensureCenterGroup,
  moveLeaf,
  moveLeafToEdge as modelMoveLeafToEdge,
  mapGroup,
  collectIds,
  eachGroup,
  findGroup,
  freshId,
  groupCount,
  hasLeafPanel,
  newInstanceId,
  groupOf,
  centerOf,
  regionsOf,
  firstCenterGroupId,
  firstGroupId,
  tabByInstance,
  tabsInGroup,
  removeTab,
  pinned,
  dropOldPreview,
  moveTabBetweenGroups,
  mergeGroups,
  moveGroupBeside,
  type LeafPlacement,
  editorInstancesInOrder,
  shownGroups,
  terminalInstancesInOrder,
  resolveActiveEditor,
  resolveActiveTerminal,
} from '../workspace/panelLayoutModel'

export type EditorGroupTab = Extract<GroupTab, { kind: 'editor' }>

export function editorTabByInstance(tree: LayoutNode, instanceId: string): EditorGroupTab | null {
  const t = tabByInstance(tree, instanceId)
  return t && t.kind === 'editor' ? t : null
}

export type InstanceState = {
  panelLayout: WorkspacePanelLayout
  terminalBindings: Record<string, string>
  editorMru: string[]
  terminalMru: string[]
  focusedPane: FocusedPane
  activeGroupId: string
}

type PanelLayoutUpdate = WorkspacePanelLayout | ((prev: WorkspacePanelLayout) => WorkspacePanelLayout)

type Action =
  | { type: 'SET_PANEL_LAYOUT'; update: PanelLayoutUpdate }
  | { type: 'OPEN_TAB'; groupId: string; tab: GroupTab }
  | { type: 'OPEN_TASKS_TAB'; groupId: string }
  | { type: 'OPEN_PREVIEW_TAB'; groupId: string; tabId: string; newId: string; protectedPaths: ReadonlySet<string> }
  | { type: 'OPEN_BOUND_TERMINAL_TAB'; groupId: string; session: string; newId: string; preview: boolean; protectedPaths: ReadonlySet<string> }
  // The reducer mints the ids from LIVE state, so that fast opens go into one new group.
  | { type: 'OPEN_ROUTED_PREVIEW_TAB'; tabId: string; protectedPaths: ReadonlySet<string>; newGroupBasis?: number }
  | { type: 'OPEN_ROUTED_TAB'; tabId: string; newGroupBasis?: number }
  | { type: 'OPEN_ROUTED_BOUND_TERMINAL_TAB'; session: string; preview: boolean; protectedPaths: ReadonlySet<string>; newGroupBasis?: number }
  | { type: 'PIN_TAB'; groupId: string; instanceId: string }
  | { type: 'SET_TAB_VIEW'; instanceId: string; patch: Partial<EditorTabView> }
  | { type: 'CLOSE_GROUP_TAB'; groupId: string; instanceId: string; passive?: boolean }
  | { type: 'CLOSE_GROUP'; groupId: string }
  | { type: 'SET_ACTIVE_GROUP_TAB'; groupId: string; instanceId: string }
  | { type: 'SET_ACTIVE_GROUP'; groupId: string }
  | { type: 'SPLIT_GROUP'; fromGroupId: string; side: SplitSide; newGroupId: string; seed: boolean; basis?: number }
  | { type: 'MOVE_TAB'; fromGroupId: string; instanceId: string; toGroupId: string; toIndex: number; protectedPaths: ReadonlySet<string> }
  | { type: 'MOVE_GROUP'; groupId: string; placement: GroupPlacement }
  | { type: 'RETARGET_PATHS'; oldPath: string; newPath: string }
  | { type: 'CLOSE_TABS_UNDER'; path: string; protectedPaths: ReadonlySet<string> }
  | { type: 'BIND_TERMINAL'; id: string; session: string }
  | { type: 'MOVE_PANE'; id: string; placement: LeafPlacement }
  | { type: 'MOVE_PANE_TO_EDGE'; id: string; side: 'left' | 'right' }
  | { type: 'FOCUS_PANE'; kind: FocusTarget; instanceId: string }

function openEditorTab(group: TabsNode, tab: Extract<GroupTab, { kind: 'editor' }>): TabsNode {
  const existing = group.tabs.find((t) => t.kind === 'editor' && t.tabId === tab.tabId)
  if (existing) {
    const tabs = existing.kind === 'editor' && existing.preview
      ? group.tabs.map((t) => (t === existing ? pinned(t) : t))
      : group.tabs
    return { ...group, tabs, activeTab: existing.instanceId }
  }
  return { ...group, tabs: [...group.tabs, tab], activeTab: tab.instanceId }
}

function previewEditorTab(
  group: TabsNode, tabId: string, newId: string, protectedPaths: ReadonlySet<string>,
): TabsNode {
  const existing = group.tabs.find((t) => t.kind === 'editor' && t.tabId === tabId)
  if (existing && existing.kind === 'editor' && !existing.preview) {
    return { ...group, activeTab: existing.instanceId }
  }
  const keep = existing?.instanceId ?? newId
  const tabs = dropOldPreview(group.tabs, keep, protectedPaths)
  const old = group.tabs.find((t): t is EditorGroupTab => t.kind === 'editor' && t.preview === true)
  const replaced = old && !tabs.some((t) => t.instanceId === old.instanceId) ? old : undefined
  if (existing) {
    return {
      ...group,
      tabs: tabs.map((t) => (t === existing ? { ...t, preview: true } : t)),
      activeTab: existing.instanceId,
    }
  }
  // Who reads one document as a page reads the next one so too.
  const { previewMode, splitDirection, splitSize } = replaced ?? {}
  const tab: GroupTab = { instanceId: newId, kind: 'editor', tabId, preview: true, previewMode, splitDirection, splitSize }
  return { ...group, tabs: [...tabs, tab], activeTab: newId }
}

function remapPlainPath(path: string, oldPath: string, newPath: string): string {
  if (path === oldPath) return newPath
  if (path.startsWith(oldPath + '/')) return newPath + path.slice(oldPath.length)
  return path
}

function remapTab(tab: string, oldPath: string, newPath: string): string {
  const diff = parseDiffTab(tab)
  if (diff) {
    const next = remapPlainPath(diff.path, oldPath, newPath)
    return next === diff.path ? tab : diffTabId(next, diff.base, diff.compare)
  }
  return remapPlainPath(tab, oldPath, newPath)
}

function tabMatchesPath(tab: string, path: string): boolean {
  const diff = parseDiffTab(tab)
  const p = diff ? diff.path : tab
  return p === path || p.startsWith(path + '/')
}

function retargetGroup(group: TabsNode, oldPath: string, newPath: string): TabsNode {
  let changed = false
  const tabs = group.tabs.map((t) => {
    if (t.kind !== 'editor') return t
    const next = remapTab(t.tabId, oldPath, newPath)
    if (next === t.tabId) return t
    changed = true
    return { ...t, tabId: next }
  })
  return changed ? { ...group, tabs } : group
}

function closeTabsUnderGroup(group: TabsNode, path: string, protectedPaths: ReadonlySet<string>): TabsNode {
  const tabs = group.tabs.filter((t) => t.kind !== 'editor' || protectedPaths.has(t.tabId) || !tabMatchesPath(t.tabId, path))
  if (tabs.length === group.tabs.length) return group
  const activeTab = tabs.some((t) => t.instanceId === group.activeTab)
    ? group.activeTab
    : (tabs[0]?.instanceId ?? '')
  return { ...group, tabs, activeTab }
}

function mapEveryGroup(layout: WorkspacePanelLayout, fn: (group: TabsNode) => TabsNode): WorkspacePanelLayout {
  function walk(node: LayoutNode): LayoutNode {
    if (node.kind === 'tabs') return fn(node)
    if (node.kind === 'split') return { ...node, children: node.children.map((c) => ({ ...c, node: walk(c.node) })) }
    return node
  }
  return { ...layout, desktop: normalizeDesktopTree(walk(layout.desktop)) }
}

export function targetGroup(state: InstanceState): string {
  const tree = state.panelLayout.desktop
  if (findGroup(tree, state.activeGroupId)) return state.activeGroupId
  const g = groupOf(tree, state.focusedPane.instanceId)
  if (g) return g
  return firstCenterGroupId(centerOf(tree)) ?? ''
}

function activeTabOf(tree: LayoutNode, groupId: string): string {
  return findGroup(tree, groupId)?.activeTab ?? ''
}

/** The tab of the active GROUP, not the last editor of the MRU: an empty group gives null. */
export function activeEditorTabOf(state: InstanceState): EditorGroupTab | null {
  const tree = state.panelLayout.desktop
  const active = activeTabOf(tree, targetGroup(state))
  return active ? editorTabByInstance(tree, active) : null
}

export function activeTabKind(group: TabsNode | null): 'editor' | 'terminal' | '' {
  if (!group) return ''
  const t = group.tabs.find((x) => x.instanceId === group.activeTab)
  return t && (t.kind === 'editor' || t.kind === 'terminal') ? t.kind : ''
}

export type OpenTarget = { groupId: string } | { new: true }

export function resolveOpenTarget(kind: 'editor' | 'terminal', state: InstanceState): OpenTarget {
  if (!state.panelLayout.panelState.separateKinds) return { groupId: (kind === 'terminal' && sessionGroup(state)) || targetGroup(state) }
  const tree = state.panelLayout.desktop
  const focused = targetGroup(state)
  const fk = activeTabKind(findGroup(tree, focused))
  if (fk === kind || fk === '') return { groupId: focused }
  const mru = kind === 'editor' ? state.editorMru : state.terminalMru
  for (const id of mru) {
    const g = groupOf(tree, id)
    if (g && g !== focused) return { groupId: g }
  }
  // Fill an empty center group before a split: a terminal in the sidebar can have the focus.
  const centerFirstId = firstCenterGroupId(centerOf(tree))
  if (centerFirstId && centerFirstId !== focused && activeTabKind(findGroup(tree, centerFirstId)) === '') {
    return { groupId: centerFirstId }
  }
  return { new: true }
}

/** The last used group beside the focused one that has a tab of `kind`: one that shows it before
 * one that has it behind another tab. */
function groupBeside(kind: 'editor' | 'terminal', state: InstanceState): string | null {
  const tree = state.panelLayout.desktop
  const groups = shownGroups(tree).filter((group) => group.id !== targetGroup(state))
  // A tab that never had the focus is not in the MRU.
  const ids = kind === 'editor' ? [...state.editorMru, ...editorInstancesInOrder(tree)] : [...state.terminalMru, ...terminalInstancesInOrder(tree)]
  const others = ids.flatMap((id) => groups.find((group) => group.tabs.some((t) => t.instanceId === id)) ?? [])
  return (others.find((group) => activeTabKind(group) === kind) ?? others[0])?.id ?? null
}

/** A link in a session opens beside it, or the document would cover the session. Null: as each other
 * file. */
export function linkGroup(state: InstanceState): string | null {
  const focused = findGroup(state.panelLayout.desktop, targetGroup(state))
  return activeTabKind(focused) === 'terminal' ? groupBeside('editor', state) : null
}

/** A session opens where sessions are, or it would cover the document that has the focus. Null: in
 * the focused group. */
export function sessionGroup(state: InstanceState): string | null {
  const focused = findGroup(state.panelLayout.desktop, targetGroup(state))
  return activeTabKind(focused) === 'editor' ? groupBeside('terminal', state) : null
}

function mintGroupId(tree: LayoutNode): string {
  return freshId(collectIds(tree), 'group')
}

type NewGroupPlacement = { target: string; side: SplitSide }

export function splitCenterGroup(
  state: InstanceState,
  basis?: number,
  placement?: NewGroupPlacement,
): [WorkspacePanelLayout, string] {
  const tree = state.panelLayout.desktop
  const target = placement?.target ?? firstCenterGroupId(centerOf(tree)) ?? firstGroupId(tree) ?? ''
  const side = placement?.side ?? 'right'
  const newGroupId = mintGroupId(tree)
  return [splitBeside(state.panelLayout, target, side, newGroupId, basis), newGroupId]
}

function pushMru(mru: string[], id: string): string[] {
  if (!id) return mru
  if (mru[0] === id) return mru
  return [id, ...mru.filter((x) => x !== id)]
}

function focusKind(tab: GroupTab | null | undefined): FocusTarget {
  return tab ? tab.kind : 'editor'
}

function sessionsDockSide(tree: LayoutNode): 'left' | 'right' | null {
  const regions = regionsOf(tree)
  if (regions.left && hasLeafPanel(regions.left, 'sessions')) return 'left'
  if (regions.right && hasLeafPanel(regions.right, 'sessions')) return 'right'
  return null
}

function newGroupPlacement(kind: 'editor' | 'terminal', tree: LayoutNode): NewGroupPlacement {
  const center = centerOf(tree)
  const groups: string[] = []
  if (center) eachGroup(center, (g) => groups.push(g.id))
  const first = groups[0] ?? firstGroupId(tree) ?? ''
  const last = groups[groups.length - 1] ?? first
  const sessionsSide = sessionsDockSide(tree)
  if (sessionsSide === 'left') {
    return kind === 'terminal' ? { target: first, side: 'left' } : { target: last, side: 'right' }
  }
  if (sessionsSide === 'right') {
    return kind === 'terminal' ? { target: last, side: 'right' } : { target: first, side: 'left' }
  }
  return { target: last, side: 'right' }
}

function pickKeys<T>(rec: Record<string, T>, keep: ReadonlySet<string>): Record<string, T> {
  const keys = Object.keys(rec)
  if (keys.every((k) => keep.has(k))) return rec
  const next: Record<string, T> = {}
  for (const k of keys) if (keep.has(k)) next[k] = rec[k]
  return next
}

function filterLive(list: string[], live: ReadonlySet<string>): string[] {
  const next = list.filter((id) => live.has(id))
  return next.length === list.length ? list : next
}

function reconcileFocus(
  focused: FocusedPane, layout: WorkspacePanelLayout,
  editorIds: ReadonlySet<string>, terminalIds: ReadonlySet<string>,
  editorMru: string[], terminalMru: string[],
): FocusedPane {
  if (focused.kind === 'editor' && !editorIds.has(focused.instanceId)) {
    return { kind: 'editor', instanceId: resolveActiveEditor(layout.desktop, editorMru) ?? '' }
  }
  if (focused.kind === 'terminal' && !terminalIds.has(focused.instanceId)) {
    const next = resolveActiveTerminal(layout.desktop, terminalMru)
    return next
      ? { kind: 'terminal', instanceId: next }
      : { kind: 'editor', instanceId: resolveActiveEditor(layout.desktop, editorMru) ?? '' }
  }
  if (focused.kind === 'tasks' && !groupOf(layout.desktop, focused.instanceId)) {
    return { kind: 'editor', instanceId: resolveActiveEditor(layout.desktop, editorMru) ?? '' }
  }
  return focused
}

function gcMaps(state: InstanceState): InstanceState {
  const tree = state.panelLayout.desktop
  const editorIds = new Set(editorInstancesInOrder(tree))
  const terminalIds = new Set(terminalInstancesInOrder(tree))
  const terminalBindings = pickKeys(state.terminalBindings, terminalIds)
  const editorMru = filterLive(state.editorMru, editorIds)
  const terminalMru = filterLive(state.terminalMru, terminalIds)
  const focusedPane = reconcileFocus(state.focusedPane, state.panelLayout, editorIds, terminalIds, editorMru, terminalMru)
  const activeGroupId = findGroup(tree, state.activeGroupId) ? state.activeGroupId
    : groupOf(tree, focusedPane.instanceId) ?? firstCenterGroupId(centerOf(tree)) ?? ''
  if (
    terminalBindings === state.terminalBindings
    && editorMru === state.editorMru && terminalMru === state.terminalMru
    && focusedPane === state.focusedPane && activeGroupId === state.activeGroupId
  ) return state
  return { ...state, terminalBindings, editorMru, terminalMru, focusedPane, activeGroupId }
}

function withDesktop(layout: WorkspacePanelLayout, raw: WorkspacePanelLayout): WorkspacePanelLayout {
  if (raw.desktop === layout.desktop) return raw
  return ensureCenterGroup({ ...raw, desktop: normalizeDesktopTree(raw.desktop) })
}

function routeOpen(
  state: InstanceState, kind: 'editor' | 'terminal', newGroupBasis?: number,
): { layout: WorkspacePanelLayout; groupId: string } {
  const r = resolveOpenTarget(kind, state)
  if ('groupId' in r) return { layout: state.panelLayout, groupId: r.groupId }
  const [layout, groupId] = splitCenterGroup(state, newGroupBasis, newGroupPlacement(kind, state.panelLayout.desktop))
  return { layout, groupId }
}

function showEditorTab(
  state: InstanceState, layout: WorkspacePanelLayout, groupId: string, tabId: string, newId: string,
  open: (group: TabsNode, tabId: string, newId: string) => TabsNode,
): InstanceState {
  const existing = tabsInGroup(layout.desktop, groupId).find((t) => t.kind === 'editor' && t.tabId === tabId)
  const activeId = existing?.instanceId ?? newId
  return gcMaps({
    ...state,
    panelLayout: mapGroup(layout, groupId, (g) => open(g, tabId, newId)),
    editorMru: pushMru(state.editorMru, activeId),
    focusedPane: { kind: 'editor', instanceId: activeId },
    activeGroupId: groupId,
  })
}

function showNewTerminalTab(
  state: InstanceState, layout: WorkspacePanelLayout, groupId: string, newId: string,
  { session, preview, protectedPaths }: { session: string; preview: boolean; protectedPaths: ReadonlySet<string> },
): InstanceState {
  const tab: GroupTab = { instanceId: newId, kind: 'terminal', ...(preview && { preview }) }
  return gcMaps({
    ...state,
    panelLayout: mapGroup(layout, groupId, (g) => ({
      ...g,
      tabs: [...(preview ? dropOldPreview(g.tabs, newId, protectedPaths) : g.tabs), tab],
      activeTab: newId,
    })),
    terminalBindings: { ...state.terminalBindings, [newId]: session },
    terminalMru: pushMru(state.terminalMru, newId),
    focusedPane: { kind: 'terminal', instanceId: newId },
    activeGroupId: groupId,
  })
}

export function instanceReducer(state: InstanceState, action: Action): InstanceState {
  const next = reduceInstance(state, action)
  return shapeOf(centerOf(next.panelLayout.desktop)) === shapeOf(centerOf(state.panelLayout.desktop))
    ? next
    : { ...next, panelLayout: evenCenterGroups(next.panelLayout) }
}

function reduceInstance(state: InstanceState, action: Action): InstanceState {
  switch (action.type) {
    case 'SET_PANEL_LAYOUT': {
      const raw = typeof action.update === 'function' ? action.update(state.panelLayout) : action.update
      const panelLayout = withDesktop(state.panelLayout, raw)
      if (panelLayout === state.panelLayout) return state
      return gcMaps({ ...state, panelLayout })
    }
    case 'OPEN_TAB': {
      const { groupId, tab } = action
      if (tab.kind !== 'editor') return state
      return showEditorTab(state, state.panelLayout, groupId, tab.tabId, tab.instanceId, (g) => openEditorTab(g, tab))
    }
    case 'OPEN_TASKS_TAB': {
      if (groupOf(state.panelLayout.desktop, TASKS_INSTANCE_ID)) return state
      if (!findGroup(state.panelLayout.desktop, action.groupId)) return state
      const tab: GroupTab = { instanceId: TASKS_INSTANCE_ID, kind: 'tasks' }
      const panelLayout = mapGroup(state.panelLayout, action.groupId,
        (g) => ({ ...g, tabs: [...g.tabs, tab], activeTab: TASKS_INSTANCE_ID }))
      return gcMaps({
        ...state, panelLayout,
        focusedPane: { kind: 'tasks', instanceId: TASKS_INSTANCE_ID },
        activeGroupId: action.groupId,
      })
    }
    case 'OPEN_PREVIEW_TAB':
      return showEditorTab(state, state.panelLayout, action.groupId, action.tabId, action.newId,
        (g, tabId, newId) => previewEditorTab(g, tabId, newId, action.protectedPaths))
    case 'OPEN_BOUND_TERMINAL_TAB':
      return showNewTerminalTab(state, state.panelLayout, action.groupId, action.newId, action)
    case 'OPEN_ROUTED_PREVIEW_TAB': {
      const { layout, groupId } = routeOpen(state, 'editor', action.newGroupBasis)
      return showEditorTab(state, layout, groupId, action.tabId, newInstanceId(layout.desktop, 'editor'),
        (g, tabId, newId) => previewEditorTab(g, tabId, newId, action.protectedPaths))
    }
    case 'OPEN_ROUTED_TAB': {
      const { layout, groupId } = routeOpen(state, 'editor', action.newGroupBasis)
      return showEditorTab(state, layout, groupId, action.tabId, newInstanceId(layout.desktop, 'editor'),
        (g, tabId, instanceId) => openEditorTab(g, { instanceId, kind: 'editor', tabId }))
    }
    case 'OPEN_ROUTED_BOUND_TERMINAL_TAB': {
      const { layout, groupId } = routeOpen(state, 'terminal', action.newGroupBasis)
      return showNewTerminalTab(state, layout, groupId, newInstanceId(layout.desktop, 'terminal'), action)
    }
    case 'PIN_TAB': {
      const panelLayout = mapGroup(state.panelLayout, action.groupId, (g) => ({
        ...g,
        tabs: g.tabs.map((t) => (t.instanceId === action.instanceId ? pinned(t) : t)),
      }))
      if (panelLayout === state.panelLayout) return state
      return gcMaps({ ...state, panelLayout })
    }
    case 'SET_TAB_VIEW': {
      // A true no-op for other tabs, because `mapGroup` always makes a new tree, which renders and
      // saves.
      const target = tabByInstance(state.panelLayout.desktop, action.instanceId)
      if (target?.kind !== 'editor') return state
      const groupId = groupOf(state.panelLayout.desktop, action.instanceId)
      if (!groupId) return state
      const panelLayout = mapGroup(state.panelLayout, groupId, (g) => ({
        ...g,
        tabs: g.tabs.map((t) =>
          t.instanceId === action.instanceId && t.kind === 'editor' ? { ...t, ...action.patch } : t),
      }))
      if (panelLayout === state.panelLayout) return state
      return { ...state, panelLayout }
    }
    case 'CLOSE_GROUP_TAB': {
      const wasFocused = state.focusedPane.instanceId === action.instanceId
      let panelLayout = mapGroup(state.panelLayout, action.groupId, (g) => removeTab(g, action.instanceId))
      const emptied = tabsInGroup(panelLayout.desktop, action.groupId).length === 0
      if (emptied && groupCount(panelLayout.desktop) > 1) {
        panelLayout = closeGroupNode(panelLayout, action.groupId)
      }
      // Focus the successor BEFORE gcMaps, or `activeTab`, the focus and the selection disagree.
      const successor = activeTabOf(panelLayout.desktop, action.groupId)
      let next: InstanceState = { ...state, panelLayout }
      if (wasFocused && successor) {
        const sTab = tabByInstance(panelLayout.desktop, successor)
        const kind = focusKind(sTab)
        next = {
          ...next,
          editorMru: kind === 'editor' ? pushMru(state.editorMru, successor) : state.editorMru,
          terminalMru: kind === 'terminal' ? pushMru(state.terminalMru, successor) : state.terminalMru,
          focusedPane: { kind, instanceId: successor },
        }
      }
      next = gcMaps(next)
      return action.passive ? { ...next, focusedPane: { ...next.focusedPane, passive: true } } : next
    }
    case 'CLOSE_GROUP':
      return gcMaps({ ...state, panelLayout: closeGroupNode(state.panelLayout, action.groupId) })
    case 'SET_ACTIVE_GROUP': {
      if (!findGroup(state.panelLayout.desktop, action.groupId)) return state
      if (state.activeGroupId === action.groupId) return state
      return { ...state, activeGroupId: action.groupId }
    }
    case 'SET_ACTIVE_GROUP_TAB': {
      const tab = tabByInstance(state.panelLayout.desktop, action.instanceId)
      const kind = focusKind(tab)
      const panelLayout = mapGroup(state.panelLayout, action.groupId, (g) =>
        (g.activeTab === action.instanceId ? g : { ...g, activeTab: action.instanceId }))
      return gcMaps({
        ...state, panelLayout,
        editorMru: kind === 'editor' ? pushMru(state.editorMru, action.instanceId) : state.editorMru,
        terminalMru: kind === 'terminal' ? pushMru(state.terminalMru, action.instanceId) : state.terminalMru,
        focusedPane: { kind, instanceId: action.instanceId },
        activeGroupId: action.groupId,
      })
    }
    case 'SPLIT_GROUP': {
      let panelLayout = splitBeside(state.panelLayout, action.fromGroupId, action.side, action.newGroupId, action.basis)
      if (panelLayout === state.panelLayout) return state
      // An editor tab is copied. A terminal tab moves, because a copy would need a new PTY.
      if (action.seed) {
        const activeId = activeTabOf(state.panelLayout.desktop, action.fromGroupId)
        const activeTab = activeId ? tabByInstance(state.panelLayout.desktop, activeId) : null
        if (activeTab?.kind === 'editor') {
          const dupId = newInstanceId(panelLayout.desktop, 'editor')
          const dup: GroupTab = { instanceId: dupId, kind: 'editor', tabId: activeTab.tabId }
          panelLayout = mapGroup(panelLayout, action.newGroupId, (g) => ({ ...g, tabs: [dup], activeTab: dupId }))
        } else if (activeTab?.kind === 'terminal') {
          panelLayout = mapGroup(panelLayout, action.fromGroupId, (g) => removeTab(g, activeId))
          panelLayout = mapGroup(panelLayout, action.newGroupId, (g) => ({ ...g, tabs: [activeTab], activeTab: activeId }))
        }
      }
      return gcMaps({ ...state, panelLayout, activeGroupId: action.newGroupId })
    }
    case 'MOVE_TAB': {
      const moved = tabByInstance(state.panelLayout.desktop, action.instanceId)
      if (!moved || groupOf(state.panelLayout.desktop, action.instanceId) !== action.fromGroupId) return state
      const panelLayout = moveTabBetweenGroups(
        state.panelLayout, action.fromGroupId, action.instanceId, action.toGroupId, action.toIndex, action.protectedPaths,
      )
      if (panelLayout === state.panelLayout) return state
      const kind = focusKind(moved)
      return gcMaps({
        ...state, panelLayout,
        editorMru: kind === 'editor' ? pushMru(state.editorMru, action.instanceId) : state.editorMru,
        terminalMru: kind === 'terminal' ? pushMru(state.terminalMru, action.instanceId) : state.terminalMru,
        focusedPane: { kind, instanceId: action.instanceId },
        activeGroupId: action.toGroupId,
      })
    }
    case 'MOVE_GROUP': {
      const { groupId, placement } = action
      if (placement.kind === 'beside') {
        if (groupId === placement.targetId) return state
        const panelLayout = moveGroupBeside(state.panelLayout, groupId, placement.targetId, placement.side)
        if (panelLayout === state.panelLayout) return state
        return gcMaps({ ...state, panelLayout, activeGroupId: groupId })
      }
      if (groupId === placement.targetGroupId) return state
      const panelLayout = mergeGroups(state.panelLayout, groupId, placement.targetGroupId)
      if (panelLayout === state.panelLayout) return state
      // A merge that does not touch the active group must not move the focus.
      const wasActive = state.activeGroupId === groupId || state.activeGroupId === placement.targetGroupId
      if (!wasActive) return gcMaps({ ...state, panelLayout })
      const active = activeTabOf(panelLayout.desktop, placement.targetGroupId)
      const aTab = active ? tabByInstance(panelLayout.desktop, active) : null
      const kind = focusKind(aTab)
      return gcMaps({
        ...state, panelLayout,
        editorMru: active && kind === 'editor' ? pushMru(state.editorMru, active) : state.editorMru,
        terminalMru: active && kind === 'terminal' ? pushMru(state.terminalMru, active) : state.terminalMru,
        focusedPane: active ? { kind, instanceId: active } : state.focusedPane,
        activeGroupId: placement.targetGroupId,
      })
    }
    case 'RETARGET_PATHS': {
      const panelLayout = mapEveryGroup(state.panelLayout, (g) => retargetGroup(g, action.oldPath, action.newPath))
      return gcMaps({ ...state, panelLayout })
    }
    case 'CLOSE_TABS_UNDER': {
      const panelLayout = mapEveryGroup(state.panelLayout, (g) => closeTabsUnderGroup(g, action.path, action.protectedPaths))
      return gcMaps({ ...state, panelLayout })
    }
    case 'BIND_TERMINAL': {
      if ((state.terminalBindings[action.id] ?? '') === action.session) return state
      const terminalBindings = { ...state.terminalBindings }
      if (action.session) terminalBindings[action.id] = action.session
      else delete terminalBindings[action.id]
      return { ...state, terminalBindings }
    }
    case 'MOVE_PANE':
      return gcMaps({ ...state, panelLayout: moveLeaf(state.panelLayout, action.id, action.placement) })
    case 'MOVE_PANE_TO_EDGE':
      return gcMaps({ ...state, panelLayout: modelMoveLeafToEdge(state.panelLayout, action.id, action.side) })
    case 'FOCUS_PANE': {
      const editorMru = action.kind === 'editor' ? pushMru(state.editorMru, action.instanceId) : state.editorMru
      const terminalMru = action.kind === 'terminal' ? pushMru(state.terminalMru, action.instanceId) : state.terminalMru
      const group = groupOf(state.panelLayout.desktop, action.instanceId)
      const activeGroupId = group ?? state.activeGroupId
      if (
        editorMru === state.editorMru && terminalMru === state.terminalMru
        && state.focusedPane.kind === action.kind && state.focusedPane.instanceId === action.instanceId
        && !state.focusedPane.passive
        && activeGroupId === state.activeGroupId
      ) return state
      return { ...state, editorMru, terminalMru, focusedPane: { kind: action.kind, instanceId: action.instanceId }, activeGroupId }
    }
  }
}

export function buildInstanceState(initial: PersistedState): InstanceState {
  const panelLayout = ensureCenterGroup(initial.panelLayout)
  const activeTab = tabByInstance(panelLayout.desktop, activeTabOf(panelLayout.desktop, initial.activeGroupId))
  return gcMaps({
    panelLayout,
    terminalBindings: initial.terminalBindings,
    editorMru: initial.editorMru,
    terminalMru: initial.terminalMru,
    focusedPane: {
      kind: focusKind(activeTab),
      instanceId: activeTab?.instanceId ?? resolveActiveEditor(panelLayout.desktop, initial.editorMru) ?? '',
      passive: true,
    },
    activeGroupId: initial.activeGroupId,
  })
}

function halfNodeBasis(nodeId: string, side: SplitSide): number | undefined {
  if (typeof document === 'undefined') return undefined
  const el = document.querySelector<HTMLElement>(`[data-group-id="${nodeId}"], [data-node-id="${nodeId}"]`)
  if (!el) return undefined
  const size = side === 'left' || side === 'right' ? el.clientWidth : el.clientHeight
  return size > 0 ? size / 2 : undefined
}

export function useLayoutState(
  initialLayout: PersistedState,
  dirtyPathsRef: MutableRefObject<ReadonlySet<string>>,
) {
  const [state, dispatch] = useReducer(instanceReducer, initialLayout, buildInstanceState)
  const [{ pane: mobilePane, back: mobileBack }, setMobilePlace] =
    useState<{ pane: MobilePane; back: MobilePane | null }>({ pane: initialLayout.mobilePane, back: null })
  const setMobilePane = useCallback((pane: MobilePane, back: MobilePane | null = null) => setMobilePlace({ pane, back }), [])
  const [layout, setLayout] = useState<WorkspaceLayout>(initialLayout.layout)
  const [recentFiles, setRecentFiles] = useState<string[]>(initialLayout.recentFiles)

  const tree = state.panelLayout.desktop

  const activeEditorId = resolveActiveEditor(tree, state.editorMru) ?? ''
  const activeTerminalId = resolveActiveTerminal(tree, state.terminalMru)
  const activeSession = activeTerminalId ? (state.terminalBindings[activeTerminalId] ?? '') : ''
  const activeGroupId = targetGroup(state)
  const activeEditorTab = activeEditorTabOf(state)
  const activeEditorTabId = activeEditorTab?.tabId ?? null

  const stateRef = useRef(state)
  useEffect(() => { stateRef.current = state })

  const newEditorId = () => newInstanceId(stateRef.current.panelLayout.desktop, 'editor')
  const newTerminalId = () => newInstanceId(stateRef.current.panelLayout.desktop, 'terminal')
  const freshGroupId = (): string => mintGroupId(stateRef.current.panelLayout.desktop)

  const resolveTarget = useCallback(() => targetGroup(stateRef.current), [])
  const groupForInstance = useCallback((instanceId: string): string =>
    groupOf(stateRef.current.panelLayout.desktop, instanceId) ?? targetGroup(stateRef.current), [])

  const resolveEditorTarget = useCallback((): OpenTarget => resolveOpenTarget('editor', stateRef.current), [])

  const resolveLinkGroup = useCallback((): string | null => linkGroup(stateRef.current), [])

  const newCenterGroup = useCallback((): string => {
    const tree = stateRef.current.panelLayout.desktop
    const placement = newGroupPlacement('editor', tree)
    const newGroupId = freshGroupId()
    dispatch({
      type: 'SPLIT_GROUP',
      fromGroupId: placement.target,
      side: placement.side,
      newGroupId,
      seed: false,
      basis: halfNodeBasis(placement.target, placement.side),
    })
    return newGroupId
  }, [])

  const setPanelLayout = useCallback((update: PanelLayoutUpdate) => {
    dispatch({ type: 'SET_PANEL_LAYOUT', update })
  }, [])

  const toggleSeparateKinds = useCallback(() => {
    setPanelLayout((prev) => {
      const { separateKinds, ...rest } = prev.panelState
      return { ...prev, panelState: separateKinds ? rest : { ...rest, separateKinds: true } }
    })
  }, [setPanelLayout])

  /** `view` is for a new tab only: the user chose that of an open one. */
  const openTab = useCallback((groupId: string, tabId: string, view?: Partial<EditorTabView>): string => {
    const newId = newEditorId()
    const existing = tabsInGroup(stateRef.current.panelLayout.desktop, groupId)
      .find((t) => t.kind === 'editor' && t.tabId === tabId)
    dispatch({ type: 'OPEN_TAB', groupId, tab: { instanceId: newId, kind: 'editor', tabId, ...view } })
    return existing?.instanceId ?? newId
  }, [])

  const openTasksTab = useCallback((groupId: string) => {
    dispatch({ type: 'OPEN_TASKS_TAB', groupId })
  }, [])

  const openPreviewTab = useCallback((groupId: string, tabId: string) => {
    dispatch({ type: 'OPEN_PREVIEW_TAB', groupId, tabId, newId: newEditorId(), protectedPaths: dirtyPathsRef.current })
  }, [dirtyPathsRef])

  const openBoundTerminalTab = useCallback((groupId: string, session: string, preview = false): string => {
    const newId = newTerminalId()
    dispatch({ type: 'OPEN_BOUND_TERMINAL_TAB', groupId, session, newId, preview, protectedPaths: dirtyPathsRef.current })
    return newId
  }, [dirtyPathsRef])

  const routedSplitBasis = (kind: 'editor' | 'terminal'): number | undefined => {
    const placement = newGroupPlacement(kind, stateRef.current.panelLayout.desktop)
    return placement.target ? halfNodeBasis(placement.target, placement.side) : undefined
  }
  const openRoutedTab = useCallback((tabId: string) => {
    dispatch({ type: 'OPEN_ROUTED_TAB', tabId, newGroupBasis: routedSplitBasis('editor') })
  }, [])
  const openRoutedPreviewTab = useCallback((tabId: string) => {
    dispatch({ type: 'OPEN_ROUTED_PREVIEW_TAB', tabId, protectedPaths: dirtyPathsRef.current, newGroupBasis: routedSplitBasis('editor') })
  }, [dirtyPathsRef])
  const openRoutedBoundTerminalTab = useCallback((session: string, preview = false) => {
    dispatch({ type: 'OPEN_ROUTED_BOUND_TERMINAL_TAB', session, preview, protectedPaths: dirtyPathsRef.current, newGroupBasis: routedSplitBasis('terminal') })
  }, [dirtyPathsRef])

  const pinTab = useCallback((groupId: string, instanceId: string) => {
    dispatch({ type: 'PIN_TAB', groupId, instanceId })
  }, [])

  const setTabView = useCallback((instanceId: string, patch: Partial<EditorTabView>) => {
    dispatch({ type: 'SET_TAB_VIEW', instanceId, patch })
  }, [])

  const closeGroupTab = useCallback((groupId: string, instanceId: string, passive?: boolean) => {
    dispatch({ type: 'CLOSE_GROUP_TAB', groupId, instanceId, passive })
  }, [])

  const closeGroup = useCallback((groupId: string) => {
    dispatch({ type: 'CLOSE_GROUP', groupId })
  }, [])

  const setActiveGroupTab = useCallback((groupId: string, instanceId: string) => {
    dispatch({ type: 'SET_ACTIVE_GROUP_TAB', groupId, instanceId })
  }, [])

  const setActiveGroup = useCallback((groupId: string) => {
    dispatch({ type: 'SET_ACTIVE_GROUP', groupId })
  }, [])

  const splitGroup = useCallback((fromGroupId: string, side: SplitSide, seed = true): string => {
    const newGroupId = freshGroupId()
    dispatch({ type: 'SPLIT_GROUP', fromGroupId, side, newGroupId, seed, basis: halfNodeBasis(fromGroupId, side) })
    return newGroupId
  }, [])

  const moveTab = useCallback((fromGroupId: string, instanceId: string, toGroupId: string, toIndex: number) => {
    dispatch({ type: 'MOVE_TAB', fromGroupId, instanceId, toGroupId, toIndex, protectedPaths: dirtyPathsRef.current })
  }, [dirtyPathsRef])

  const moveTabToSplit = useCallback((fromGroupId: string, instanceId: string, targetGroupId: string, side: SplitSide) => {
    const newGroupId = freshGroupId()
    dispatch({ type: 'SPLIT_GROUP', fromGroupId: targetGroupId, side, newGroupId, seed: false, basis: halfNodeBasis(targetGroupId, side) })
    dispatch({ type: 'MOVE_TAB', fromGroupId, instanceId, toGroupId: newGroupId, toIndex: 0, protectedPaths: dirtyPathsRef.current })
  }, [dirtyPathsRef])

  const moveGroup = useCallback((groupId: string, placement: GroupPlacement) => {
    dispatch({ type: 'MOVE_GROUP', groupId, placement })
  }, [])

  const retargetPaths = useCallback((oldPath: string, newPath: string) => {
    dispatch({ type: 'RETARGET_PATHS', oldPath, newPath })
  }, [])

  const closeTabsUnder = useCallback((path: string) => {
    dispatch({ type: 'CLOSE_TABS_UNDER', path, protectedPaths: dirtyPathsRef.current })
  }, [dirtyPathsRef])

  const focusPane = useCallback((kind: FocusTarget, instanceId: string) => {
    dispatch({ type: 'FOCUS_PANE', kind, instanceId })
  }, [])
  const bindTerminal = useCallback((id: string, session: string) => {
    dispatch({ type: 'BIND_TERMINAL', id, session })
  }, [])
  const movePane = useCallback((id: string, placement: LeafPlacement) => {
    dispatch({ type: 'MOVE_PANE', id, placement })
  }, [])
  const moveLeafToEdge = useCallback((id: string, side: 'left' | 'right') => {
    dispatch({ type: 'MOVE_PANE_TO_EDGE', id, side })
  }, [])

  const updateLayout = useCallback((partial: Partial<WorkspaceLayout>) => {
    setLayout((prev) => ({ ...prev, ...partial }))
  }, [])

  const addRecentFile = useCallback((path: string) => {
    setRecentFiles((prev) => {
      const next = [path, ...prev.filter((p) => p !== path)]
      return next.length > 50 ? next.slice(0, 50) : next
    })
  }, [])

  return {
    panelLayout: state.panelLayout,
    terminalBindings: state.terminalBindings,
    editorMru: state.editorMru,
    terminalMru: state.terminalMru,
    focusedPane: state.focusedPane,
    activeGroupId,
    activeEditorTab,
    activeEditorTabId,
    activeEditorId,
    activeTerminalId,
    activeSession,
    mobilePane,
    mobileBack,
    layout,
    recentFiles,
    setPanelLayout,
    toggleSeparateKinds,
    openTab,
    openTasksTab,
    openPreviewTab,
    openBoundTerminalTab,
    openRoutedTab,
    openRoutedPreviewTab,
    openRoutedBoundTerminalTab,
    resolveLinkGroup,
    resolveEditorTarget,
    newCenterGroup,
    pinTab,
    setTabView,
    closeGroupTab,
    closeGroup,
    setActiveGroupTab,
    setActiveGroup,
    splitGroup,
    moveTab,
    moveTabToSplit,
    moveGroup,
    focusPane,
    bindTerminal,
    movePane,
    moveLeafToEdge,
    retargetPaths,
    closeTabsUnder,
    resolveTarget,
    groupForInstance,
    setMobilePane,
    updateLayout,
    addRecentFile,
  }
}
