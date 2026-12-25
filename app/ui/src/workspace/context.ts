import type { FileLink } from './markdown'
import { createContext, useContext, type ReactNode, type MutableRefObject, type Dispatch, type SetStateAction } from 'react'
import type { AgentSession, Project, FileNode, HistorySession } from '../types'
import type { WorktreeInfo } from '../hooks/useProjectWorktrees'
import type {
  FileState, EditorTabView, MobilePane, WorkspaceLayout,
  WorkspacePanelLayout, GroupTab, FocusedPane,
} from '../hooks/workspaceTypes'
import type { ResizeSplitOptions } from './panelLayoutModel'
import type { CapabilityState, InteractionState } from '../hooks/useVoice'
import type { ChatVoice } from '../chat/VoiceTake'
import type { WorkspaceData } from './resources'
import type { AttentionBadge, AttentionTaskIds } from '../hooks/useAttention'

export type { WorkspaceData, WorkspaceGitResource, WorkspaceSessionsResource } from './resources'

export type FocusTarget = 'editor' | 'explorer' | 'terminal' | 'tasks'

// `instanceId`: only the matching editor pane takes the jump.
/** Without an instance it only gives the focus to the active editor. `anchor` is the id of a heading.
 * `keepFocus`: the user did something else since then. */
export type JumpRequest = { key: number; path: string; line?: number; anchor?: string; scroll?: boolean; instanceId?: string; keepFocus?: boolean }
export type InsertRequest = { text: string; key: number }

export type PanePlacement = { targetId: string; side: SplitSide }

export type GroupPlacement =
  | { kind: 'beside'; targetId: string; side: SplitSide }
  | { kind: 'merge'; targetGroupId: string }

export type WorkspaceProject = {
  name: string
  path: string
  worktree?: string | null
  effectivePath: string
}

export type WorkspaceViewport = {
  isMobile: boolean
  isLandscape: boolean
  isTouch: boolean
}

export type WorkspaceEnv = {
  project: WorkspaceProject
  viewport: WorkspaceViewport
  projects: Project[]
  activeProject: string
  worktrees: WorktreeInfo[]
  activeWorktree: string | null
  badgesByProject: Record<string, AttentionBadge>
  attentionTaskIds: AttentionTaskIds
  projectSessionCounts: Record<string, { active: number; total: number }> | null
  notificationBell?: ReactNode
  notice?: ReactNode
  usageIndicator?: ReactNode
  selectProject: (name: string) => void
  // id = the worktree's absolute path; null = the primary checkout.
  selectWorktree: (id: string | null) => void
  reorderProjects: (fromName: string, toName: string) => void
  removeProject: (project: Project) => void
  addProject: () => void
  openSchedules: () => void
  markAllRead: (projectName: string) => void
}

export type WorkspaceEditorBuffers = {
  files: Record<string, FileState>
  jumpRequest: JumpRequest | null
}

export type WorkspaceEditorTabs = {
  dirtyTabs: Set<string>
  conflictTabs: Set<string>
}

export type WorkspaceSelection = {
  activeSession: string
  // The group, which can be EMPTY and then has no tab.
  activeGroupId: string
  // Null for an empty group.
  activeEditorTab: GroupTab | null
  activeEditorTabId: string | null
  terminalBindings: Record<string, string>
  focusedPane: FocusedPane
  activeEditorId: string
  activeTerminalId: string | null
  selectedFilePath: string | null
  explorerFocusedPath: string | null
  focusTarget: FocusTarget
  recentFiles: string[]
  showSearch: boolean
}

export type WorkspaceLayoutContextValue = {
  layout: WorkspaceLayout
  mobilePane: MobilePane
  /** Where the back button goes from a pane that a link of another pane opened. */
  mobileBack: MobilePane | null
  // The flat `layout` and `mobilePane` lead for the visibility; the provider mirrors them onto the
  // tree.
  panelLayout: WorkspacePanelLayout
}

export type PanelId =
  | 'projects' | 'files' | 'changes' | 'sessions'
  | 'tasks' | 'editor' | 'terminal'

export type SplitSide = 'left' | 'right' | 'above' | 'below'

export type WorkspaceRawActions = {
  setActiveTab: (tab: string) => void
  setMobilePane: (pane: MobilePane, back?: MobilePane) => void
  updateLayout: (patch: Partial<WorkspaceLayout>) => void
  openPreviewTab: (path: string) => void
  // Opens in the group of a SPECIFIC editor instance, not of the active one.
  openPreviewDiffTabByIdIn: (instanceId: string, tabId: string) => void
  setJumpRequest: (req: JumpRequest | null) => void
  setShowSearch: (value: boolean | ((prev: boolean) => boolean)) => void
  // Lets a tab bar save the live draft without a subscription to `files`, which changes at each
  // keystroke.
  filesRef: MutableRefObject<Record<string, FileState>>
}

export type WorkspaceCommands = {
  openFile: (path: string) => void
  previewFile: (path: string) => void
  openFileAtLine: (path: string, line: number, column?: number) => void
  /** For a link in a text that the user reads: a Markdown file opens as a page. */
  followLink: (link: FileLink) => void
  openDiff: (path: string, opts?: { preview?: boolean; base?: string; compare?: string }) => void
  openDiffTabId: (tabId: string, opts?: { preview?: boolean }) => void
  selectTab: (tab: string, id?: string) => void

  saveFile: (path: string, content: string) => Promise<{ conflict: boolean }>
  forceSave: (path: string, content: string) => Promise<void>
  acceptDisk: (path: string, offerUndo?: boolean) => void
  updateDraft: (path: string, content: string) => void
  updateViewport: (path: string, line: number) => void
  // `worktree` is where the rename or the delete happened (null = the project root).
  retargetPaths: (oldPath: string, newPath: string, worktree: string | null) => void
  deletePath: (path: string, worktree: string | null) => void

  openToSide: (path: string, side?: SplitSide) => void
  closePane: (id: string, passive?: boolean) => void
  focusPane: (kind: FocusTarget, instanceId: string) => void
  movePane: (id: string, placement: PanePlacement) => void
  // At the ROOT edge. Beside the center it would be moved to the left sidebar.
  moveLeafToEdge: (id: string, side: 'left' | 'right') => void

  // `seed` false gives an empty group. Else an editor tab is duplicated and a terminal tab is
  // moved.
  splitGroup: (groupId: string, side: SplitSide, seed?: boolean) => void
  closeGroup: (groupId: string) => void
  setActiveGroup: (groupId: string) => void
  pinTab: (instanceId: string) => void

  // `from` equal to `to` is a reorder in the group.
  moveTab: (fromGroupId: string, instanceId: string, toGroupId: string, toIndex: number) => void
  moveTabToSplit: (fromGroupId: string, instanceId: string, targetGroupId: string, side: SplitSide) => void
  moveGroup: (groupId: string, placement: GroupPlacement) => void

  clickSession: (name: string) => void
  /** For a row of the list, which can be older than its session. */
  openRow: (row: AgentSession, beside?: boolean) => void

  setSelectedFilePath: (path: string | null) => void
  setExplorerFocusedPath: (path: string | null) => void
  setFocusTarget: (target: FocusTarget) => void

  expandFolderInFiles: (path: string) => void
  /** What was done in the checkout of this folder: a worktree against its base, else the files that
   * are not committed. `agent` is the session that comments on lines are for. */
  showChangesOf: (folder: string, agent: string) => void
  /** The old sessions in the Sessions panel. */
  showHistory: () => void
  setFilesMode: (mode: 'tree' | 'search') => void
  showQuickOpen: () => void
  closeFocusedSurface: () => boolean

  // Absent: open. Focused: close. Else focus.
  toggleTasks: () => void
  showTasks: (groupId: string) => void

  collapsePanel: (panel: PanelId, collapsed: boolean) => void
  resizeSplitChild: (splitId: string, childId: string, basis: number, options?: ResizeSplitOptions) => void
  toggleDock: () => void
  toggleActivity: () => void
  resetLayout: () => void
  setTabView: (instanceId: string, patch: Partial<EditorTabView>) => void
  setAutocomplete: (enabled: boolean) => void
  toggleSeparateKinds: () => void

  actions: WorkspaceRawActions
}

export type VoiceControlState = {
  eligible: boolean
  capability: CapabilityState
  state: InteractionState
  onRecord: () => void
  onStop: () => void
  onOpen: () => void
}

/** Puts a text into the input of a session, sends nothing, and shows that session. */
export type Quote = { session: string; send: (text: string) => void }

/** One voice and one tray for the screen: panels never own a voice of their own. */
export type WorkspaceVoiceSurface = {
  editor: VoiceControlState
  terminal: VoiceControlState
  /** The composers of Chat: no tray, and bound to a session instead of a pane. */
  chat: ChatVoice
  editorInsert: InsertRequest | null
  terminalSend: InsertRequest | null
  /** Null: no agent is open. */
  quote: Quote | null
}

const INERT_VOICE_CONTROL: VoiceControlState = {
  eligible: false,
  capability: { status: 'checking' },
  state: 'idle',
  onRecord: () => {},
  onStop: () => {},
  onOpen: () => {},
}

export const DEFAULT_WORKSPACE_VOICE: WorkspaceVoiceSurface = {
  editor: INERT_VOICE_CONTROL,
  terminal: INERT_VOICE_CONTROL,
  chat: {
    available: false, state: 'idle', elapsedMs: 0, session: null, failure: null,
    onRecord: () => {}, onStop: () => {}, onDiscard: () => {}, onRetry: () => {},
  },
  editorInsert: null,
  terminalSend: null,
  quote: null,
}

/** Owned by the provider, so it survives a collapsed section or a hidden dock. */
export type WorkspaceFileTreeResource = {
  data: FileNode[] | null
  expandDir: (dirPath: string) => Promise<void>
  patchTree: Dispatch<SetStateAction<FileNode[] | null>>
  refresh: () => Promise<void>
  clearLoadedDirs: () => void
}

export type WorkspaceHistoryResource = {
  data: HistorySession[] | null
  loading: boolean
  refresh: () => Promise<void>
}

export type WorkspacePanelResources = {
  fileTree: WorkspaceFileTreeResource
  history: WorkspaceHistoryResource
}

/** Buffered in the provider, so that a reveal before the Files panel mounts is not lost. */
export type FolderRevealIntent = { path: string; key: number }

export type WorkspaceControllers = {
  drainReveal: () => void
}

export type WorkspaceControllerRegistry = {
  controllers: MutableRefObject<WorkspaceControllers>
  revealBuffer: MutableRefObject<FolderRevealIntent | null>
}

export const WorkspaceEnvContext = createContext<WorkspaceEnv | null>(null)
export const WorkspaceDataContext = createContext<WorkspaceData | null>(null)
export const WorkspaceSelectionContext = createContext<WorkspaceSelection | null>(null)
// Apart from `selection`: `buffers` changes at each keystroke, `tabs` only when a tab becomes dirty
// or conflicted.
export const WorkspaceEditorBuffersContext = createContext<WorkspaceEditorBuffers | null>(null)
export const WorkspaceEditorTabsContext = createContext<WorkspaceEditorTabs | null>(null)
export const WorkspaceLayoutContext = createContext<WorkspaceLayoutContextValue | null>(null)
export const WorkspaceCommandsContext = createContext<WorkspaceCommands | null>(null)
export const WorkspaceControllersContext =
  createContext<WorkspaceControllerRegistry | null>(null)
// Null outside the provider: the panel then uses its own hook.
export const WorkspacePanelResourcesContext =
  createContext<WorkspacePanelResources | null>(null)
export const WorkspaceVoiceContext =
  createContext<WorkspaceVoiceSurface>(DEFAULT_WORKSPACE_VOICE)

function useRequired<T>(ctx: React.Context<T | null>, name: string): T {
  const value = useContext(ctx)
  if (value === null) throw new Error(`${name} must be used within a WorkspaceProvider`)
  return value
}

export const useWorkspaceEnv = (): WorkspaceEnv =>
  useRequired(WorkspaceEnvContext, 'useWorkspaceEnv')
export const useWorkspaceDataContext = (): WorkspaceData =>
  useRequired(WorkspaceDataContext, 'useWorkspaceDataContext')
export const useWorkspaceSelection = (): WorkspaceSelection =>
  useRequired(WorkspaceSelectionContext, 'useWorkspaceSelection')
export const useWorkspaceEditorBuffers = (): WorkspaceEditorBuffers =>
  useRequired(WorkspaceEditorBuffersContext, 'useWorkspaceEditorBuffers')
export const useWorkspaceEditorTabs = (): WorkspaceEditorTabs =>
  useRequired(WorkspaceEditorTabsContext, 'useWorkspaceEditorTabs')
export const useWorkspaceLayout = (): WorkspaceLayoutContextValue =>
  useRequired(WorkspaceLayoutContext, 'useWorkspaceLayout')
export const useWorkspaceCommands = (): WorkspaceCommands =>
  useRequired(WorkspaceCommandsContext, 'useWorkspaceCommands')
export const useWorkspaceControllers = (): WorkspaceControllerRegistry =>
  useRequired(WorkspaceControllersContext, 'useWorkspaceControllers')

export const useOptionalWorkspacePanelResources = (): WorkspacePanelResources | null =>
  useContext(WorkspacePanelResourcesContext)

export const useWorkspaceVoiceSurface = (): WorkspaceVoiceSurface =>
  useContext(WorkspaceVoiceContext)
