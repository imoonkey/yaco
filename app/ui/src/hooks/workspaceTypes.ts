import type { PanelId, FocusTarget } from '../workspace/context'
import type { MobileDock } from '../workspace/panelMeta'

export type FileStatus = 'clean' | 'dirty' | 'saving' | 'conflict' | 'missing'

export type LoadError = { status: number; message: string }

export type FileState = {
  serverContent: string | null
  serverRevision: number | null
  draft: string | null
  baseRevision: number | null
  viewportLine: number
  status: FileStatus
  editedAt: number
  loadError: LoadError | null
  /** The bytes on disk are not UTF-8 text, so the server refuses a save. */
  readOnly?: boolean
}

export type PreviewMode = 'edit' | 'preview' | 'split'
export type SplitDirection = 'horizontal' | 'vertical'

export type EditorTabView = {
  previewMode: PreviewMode
  splitDirection: SplitDirection
  splitSize: number
}

export type MobilePane = 'files' | 'editor' | 'tasks' | 'terminal'

export function mobilePaneToDock(pane: MobilePane): MobileDock {
  return pane === 'files' ? 'browse' : pane
}

export function mobileDockToPane(dock: MobileDock): MobilePane {
  return dock === 'browse' ? 'files' : dock
}

export type WorkspaceLayout = {
  showSidebar: boolean
  showRightPanel: boolean
  showProjects: boolean
  showExplorer: boolean
  showSessions: boolean
  showChanges: boolean
  showTextSearch: boolean
  autocompleteEnabled: boolean
  leftSize: number
  rightSize: number
  explorerSize: number
  searchSize: number
  changesSize: number
  sessionSize: number
  projectSize: number
}

export type PersistedDraftEntry = {
  draft: string | null
  baseRevision: number | null
  viewportLine: number
  updatedAt: number
  /** Not stored: the disk has other text than the draft started from, or no file. */
  isOnlyHere?: boolean
}

export type PersistedDraftsByWorktree = Record<string, Record<string, PersistedDraftEntry>>

/** The LEGACY shape, only for the migration of stored layouts. */
export type EditorView = {
  openTabs: string[]
  activeTab: string | null
  previewTab: string | null
}

/** `passive`: no act of the user came after the load of the page or the end of a session, so a
 * terminal that this shows leaves the keyboard focus in an input. */
export type FocusedPane = { kind: FocusTarget; instanceId: string; passive?: true }

export type PersistedState = {
  terminalBindings: Record<string, string>
  editorMru: string[]
  terminalMru: string[]
  activeGroupId: string
  mobilePane: MobilePane
  layout: WorkspaceLayout
  recentFiles: string[]
  panelLayout: WorkspacePanelLayout
}

export const DEFAULT_LAYOUT: WorkspaceLayout = {
  showSidebar: true,
  showRightPanel: true,
  showProjects: true,
  showExplorer: true,
  showSessions: true,
  showChanges: true,
  showTextSearch: false,
  autocompleteEnabled: false,
  leftSize: 220,
  rightSize: 420,
  explorerSize: 250,
  searchSize: 200,
  changesSize: 150,
  sessionSize: 180,
  projectSize: 120,
}

export function isDiffTab(tab: string | null): boolean {
  return typeof tab === 'string' && tab.startsWith('diff:')
}

export function isFileTab(tab: string | null): tab is string {
  return typeof tab === 'string' && tab.length > 0 && !isDiffTab(tab)
}

export function diffTabId(path: string, base?: string, compare?: string): string {
  return base && compare
    ? `diff:${path}?base=${encodeURIComponent(base)}&compare=${encodeURIComponent(compare)}`
    : `diff:${path}`
}

export function parseDiffTab(tab: string): { path: string; base?: string; compare?: string } | null {
  if (!tab.startsWith('diff:')) return null
  const rest = tab.slice(5)
  const qIdx = rest.indexOf('?')
  if (qIdx === -1) return { path: rest }
  const path = rest.slice(0, qIdx)
  const params = new URLSearchParams(rest.slice(qIdx + 1))
  return { path, base: params.get('base') ?? undefined, compare: params.get('compare') ?? undefined }
}

export function defaultFileState(): FileState {
  return { serverContent: null, serverRevision: null, draft: null, baseRevision: null, viewportLine: 1, status: 'clean', editedAt: 0, loadError: null }
}

export function layoutKey(project: string): string {
  return `yaco-workspace:${project}`
}

export function draftsKey(project: string): string {
  return `yaco-drafts:${project}`
}

export function loadStoredSize(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

export function dedupeTabs(tabs: string[]): string[] {
  const seen = new Set<string>()
  const next: string[] = []
  for (const tab of tabs) {
    if (!tab || seen.has(tab)) continue
    seen.add(tab)
    next.push(tab)
  }
  return next
}

export type LeafNode = {
  kind: 'leaf'
  id: string
  panel: PanelId
  collapsed?: boolean
}

export type SplitChild = {
  node: LayoutNode
  basis?: number
  /** The user dragged a divider to this `basis`. */
  byHand?: boolean
  grow?: boolean
  hidden?: boolean
}

export type SplitAxis = 'row' | 'col'

export type SplitNode = {
  kind: 'split'
  id: string
  axis: SplitAxis
  children: SplitChild[]
}

export type GroupTabKind = 'editor' | 'terminal' | 'tasks'

export const TASKS_INSTANCE_ID = 'tasks'

/** A field at its default is OMITTED. `tabId` is a path or `diff:<path>?...`; two tabs with the
 * same one share the buffer. */
export type GroupTab =
  | { instanceId: string; kind: 'editor'; tabId: string; preview?: boolean; pinned?: boolean; previewMode?: PreviewMode; splitDirection?: SplitDirection; splitSize?: number }
  | { instanceId: string; kind: 'terminal'; preview?: boolean }
  | { instanceId: string; kind: 'tasks' }

export type EditorGroupTab = Extract<GroupTab, { kind: 'editor' }>
export type TerminalGroupTab = Extract<GroupTab, { kind: 'terminal' }>

/** `id` is never the `instanceId` of a tab. `activeTab` is '' in an empty group, which stays. */
export type TabsNode = {
  kind: 'tabs'
  id: string
  tabs: GroupTab[]
  activeTab: string
}

export type LayoutNode = LeafNode | SplitNode | TabsNode

export type PanelState = {
  files: { mode: 'tree' | 'search' }
  separateKinds?: boolean
}

export type WorkspacePanelLayout = {
  version: 1
  desktop: LayoutNode
  mobile: { activeDock: MobileDock }
  panelState: PanelState
  /** The viewport that the `basis` values were made for; without it they are used as they are. */
  refSize?: { w: number; h: number }
}
