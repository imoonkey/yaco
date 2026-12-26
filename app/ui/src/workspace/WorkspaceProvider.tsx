import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode,
} from 'react'
import { useWorkspaceState } from '../hooks/useWorkspaceState'
import { diffTabId, isFileTab, mobilePaneToDock, TASKS_INSTANCE_ID, type LayoutNode } from '../hooks/workspaceTypes'
import { useIsMobile, useIsLandscape, useIsTouch } from '../hooks/useIsMobile'
import { useFileTree, useHistory, wasSessionLost } from '../hooks/useApi'
import { useWorkspaceData } from './resources'
import { nameNow, resolveSessionClick, resolveOpenBeside, stepSessionMisses, findRenames, loadSessionIds, saveSessionIds, sessionIdsByName, STARTING_SESSION_PREFIX } from './useWorkspaceSessions'
import {
  collapsePanel as modelCollapsePanel,
  resizeSplitChild as modelResizeSplitChild,
  editorTabsInGroup,
  tabsInGroup,
  groupCount,
  setDockVisible as modelSetDockVisible,
  setActivityVisible as modelSetActivityVisible,
  sidebarVisibility,
  groupOf,
  regionsOf,
  setActiveDock as modelSetActiveDock,
  resetLayout as modelResetLayout,
  relayoutToViewport as modelRelayoutToViewport,
} from './panelLayoutModel'
import { toast } from 'sonner'
import { offerCopy } from '../lib/offerCopy'
import { useGoneDrafts } from './useGoneDrafts'
import { toastFailure } from '../lib/write'
import { newRequestKey } from '../lib/takeRequest'
import { wantTask } from '../tasks/taskPlaces'
import { isTyping } from '../lib/typing'
import type { FileLink } from './markdown'
import { isMarkdownFile } from '../lib/binaryFiles'
import { getChatSession, renameChatSessions, showChatEnd } from '../chat/sessionStore'
import type { AgentSession, Project } from '../types'
import type { SessionWait } from './sessionGroups'
import { setSessionTab } from './sessionTab'
import { listedCheckout as findCheckout } from '../chat/filePaths'
import { compareKey, renameCompareAgent, setCompare, WORKING_TREE } from './compareState'
import type { WorktreeInfo } from '../hooks/useProjectWorktrees'
import type { WorkspaceVisibilityReport, AttachSessionIntent } from './visibility'
import type { AttentionBadge, AttentionTaskIds } from '../hooks/useAttention'
import {
  WorkspaceEnvContext, WorkspaceDataContext, WorkspaceSelectionContext,
  WorkspaceEditorBuffersContext, WorkspaceEditorTabsContext,
  WorkspaceLayoutContext, WorkspaceCommandsContext, WorkspaceControllersContext,
  WorkspacePanelResourcesContext,
  type WorkspaceEnv, type WorkspaceSelection, type WorkspaceLayoutContextValue,
  type WorkspaceEditorBuffers, type WorkspaceEditorTabs,
  type WorkspaceCommands, type WorkspaceControllers, type WorkspaceRawActions,
  type WorkspaceControllerRegistry, type FolderRevealIntent, type WorkspacePanelResources,
  type FocusTarget, type JumpRequest, type PanelId,
  type SplitSide,
} from './context'
import type { ResizeSplitOptions } from './panelLayoutModel'

export type WorkspaceProviderProps = {
  projectName: string
  projectPath: string
  worktree?: string | null
  worktrees: WorktreeInfo[]
  isListCurrent: boolean
  activeWorktree: string | null
  onWorktreeSelect: (id: string | null) => void
  refreshWorktrees: () => Promise<void>
  projects: Project[]
  activeProject: string
  badgesByProject: Record<string, AttentionBadge>
  badgesBySession: Record<string, AttentionBadge>
  sessionWaits: ReadonlyMap<string, SessionWait>
  attentionTaskIds: AttentionTaskIds
  projectSessionCounts: Record<string, { active: number; total: number }> | null
  onProjectSelect: (name: string) => void
  onProjectReorder: (fromName: string, toName: string) => void
  onProjectRemove: (project: Project) => void
  onAddProject: () => void
  onOpenSchedules: () => void
  onMarkAllRead: (projectName: string) => void
  ackSession: (project: string, sessionName: string) => void
  onVisibilityReport?: (report: WorkspaceVisibilityReport) => void
  attachIntent?: AttachSessionIntent | null
  clearAttachIntent?: () => void
  notificationBell?: ReactNode
  notice?: ReactNode
  usageIndicator?: ReactNode
  children: ReactNode
}

/** How long an attach intent waits for its session to appear in the list. */
const ATTACH_INTENT_MS = 10_000
/** After this the two answers are not of one bad read. */
const SECOND_LOOK_MS = 3000

const NOOP_CONTROLLERS: WorkspaceControllers = {
  drainReveal: () => {},
}

function visibleTerminalIds(node: LayoutNode, out: string[] = []): string[] {
  if (node.kind === 'tabs') {
    for (const t of node.tabs) if (t.kind === 'terminal' && t.instanceId === node.activeTab) out.push(t.instanceId)
  } else if (node.kind === 'split') {
    for (const c of node.children) if (c.hidden !== true) visibleTerminalIds(c.node, out)
  }
  return out
}

export function WorkspaceProvider(props: WorkspaceProviderProps) {
  const {
    projectName, projectPath, worktree, worktrees, isListCurrent, activeWorktree, onWorktreeSelect, refreshWorktrees,
    projects, activeProject, badgesByProject, badgesBySession, sessionWaits,
    attentionTaskIds, projectSessionCounts,
    onProjectSelect, onProjectReorder, onProjectRemove, onAddProject, onOpenSchedules, onMarkAllRead,
    ackSession, onVisibilityReport,
    attachIntent, clearAttachIntent, notificationBell, notice, usageIndicator, children,
  } = props

  const isMobile = useIsMobile()
  const isLandscape = useIsLandscape()
  const isTouch = useIsTouch()
  // The id of a worktree IS its absolute path. It scopes only the file and git views.
  const effectivePath = activeWorktree ?? projectPath

  const ws = useWorkspaceState(projectName, projectPath, worktree)
  const {
    activeGroupId, activeEditorTab, activeEditorTabId, activeSession,
    mobilePane, mobileBack, layout, panelLayout, setPanelLayout, files, filesRef, dirtyTabs, conflictTabs, recentFiles,
    terminalBindings, focusedPane,
    activeEditorId, activeTerminalId,
    focusPane, bindTerminal, movePane, moveLeafToEdge,
    splitGroup, openBoundTerminalTab, closeGroupTab, closeGroup, setActiveGroupTab, setActiveGroup,
    openTasksTab,
    pinTab, moveTab, moveTabToSplit, moveGroup,
    setTabView,
    openFileInGroup, previewDiffInGroup,
    openFileRouted, previewFileRouted, openDiffRouted, previewDiffRouted,
    openBoundTerminalRouted, openFileAtLineRouted, openLinkRouted, toggleSeparateKinds,
    resolveTarget, groupForInstance,
    setMobilePane, updateLayout,
    saveFile, forceSave, acceptDisk, updateFileDraft, updateFileViewport,
    retargetPaths: retargetTabPaths, onDeletePath,
    filesByWorktree, dropDraft,
  } = ws
  useGoneDrafts({ filesByWorktree, projectPath, worktrees, isListCurrent, forget: dropDraft })
  const focusTarget = focusedPane.kind

  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(() => (
    isFileTab(activeEditorTabId) ? activeEditorTabId : null
  ))
  const [explorerFocusedPath, setExplorerFocusedPath] = useState<string | null>(null)
  const [jumpRequest, setJumpRequest] = useState<JumpRequest | null>(null)
  const [showSearch, setShowSearch] = useState(false)

  const [prevActiveTabId, setPrevActiveTabId] = useState(activeEditorTabId)
  if (activeEditorTabId !== prevActiveTabId) {
    setPrevActiveTabId(activeEditorTabId)
    if (isFileTab(activeEditorTabId)) setSelectedFilePath(activeEditorTabId)
  }

  const controllersRef = useRef<WorkspaceControllers>(NOOP_CONTROLLERS)
  const revealBufferRef = useRef<FolderRevealIntent | null>(null)
  const revealKeyRef = useRef(0)
  const registry = useMemo<WorkspaceControllerRegistry>(
    () => ({ controllers: controllersRef, revealBuffer: revealBufferRef }), [],
  )

  // Owned here because the provider is always mounted: the panel bodies unmount when a section
  // collapses or the dock hides.
  const fileTreeHook = useFileTree(projectName, worktree)
  const history = useHistory(projectName)

  const historyRefreshRef = useRef(history.refresh)
  useEffect(() => { historyRefreshRef.current = history.refresh })
  const onSessionChange = useCallback(() => { void historyRefreshRef.current() }, [])

  const activeIdsRef = useRef({ editor: activeEditorId, terminal: activeTerminalId })
  const bindingsRef = useRef(terminalBindings)
  useEffect(() => {
    activeIdsRef.current = { editor: activeEditorId, terminal: activeTerminalId }
    bindingsRef.current = terminalBindings
  })

  // Seeded at 1: a session that died between two reloads goes at the first poll without it.
  const missRef = useRef<Map<string, number>>(new Map())
  useEffect(() => {
    missRef.current = new Map(Object.values(terminalBindings).filter(Boolean).map((s) => [s, 1]))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // With no live terminal the focus is refused: never write a dead id.
  const setFocusTarget = useCallback((kind: FocusTarget) => {
    const ids = activeIdsRef.current
    if (kind === 'terminal') {
      if (!ids.terminal) return
      focusPane('terminal', ids.terminal)
      return
    }
    focusPane(kind, kind === 'editor' ? ids.editor : kind)
  }, [focusPane])

  // The old name also leaves the miss map, or a poll that races the rebind takes the rename for a
  // death. A name that a terminal shows already gets no second one.
  const followRenames = useCallback((renames: ReadonlyMap<string, string>, stored: ReadonlyMap<string, string>) => {
    const bindings = Object.entries(bindingsRef.current)
    const bound = new Set(bindings.map(([, session]) => session))
    for (const [id, session] of bindings) {
      const name = renames.get(session)
      if (!name || bound.has(name)) continue
      bindTerminal(id, name)
      missRef.current.delete(session)
    }
    renameChatSessions(renames, stored)
    renameCompareAgent(renames)
  }, [bindTerminal])
  const onRenamed = useCallback((from: string, to: string) => {
    const renames = new Map([[from, to]])
    followRenames(renames, renames)
  }, [followRenames])

  // Through a ref to `clickSession`: a plain bind does nothing when there is no terminal pane, and
  // then a dead id has the focus.
  const attachSessionRef = useRef<(name: string) => void>(() => {})
  const onAttachSession = useCallback((name: string) => { attachSessionRef.current(name) }, [])

  // Two answers without a bound session close its terminal, but not when a crash took the session.
  // Counts answers, not changes of the list: the second answer is often equal to the first.
  const sessionIdsRef = useRef<ReadonlyMap<string, string> | null>(null)
  const refreshSessionsRef = useRef<() => Promise<void>>(async () => {})
  const closeEnded = useCallback(async (session: string, id: string | undefined) => {
    if (id && await wasSessionLost(id)) return
    if (!missRef.current.delete(session)) return // It came back.
    sessionIdsRef.current = new Map([...sessionIdsRef.current ?? []].filter(([name]) => name !== session))
    saveSessionIds(projectName, sessionIdsRef.current)
    for (const [instance, bound] of Object.entries(bindingsRef.current)) {
      if (bound === session) closeGroupTab(groupForInstance(instance), instance, true)
    }
    const { draft } = getChatSession(session)
    if (draft.trim()) offerCopy(`${session} has ended. Its draft was not sent`, draft, `draft:${session}`)
  }, [projectName, closeGroupTab, groupForInstance])
  const reconcileSessions = useCallback((sessions: AgentSession[]) => {
    const stored = loadSessionIds(projectName)
    const before = sessionIdsRef.current ?? stored
    const ids = sessionIdsByName(sessions, before)
    // What is stored can show a rename of a session that only another window saw.
    const storedRenames = findRenames(stored, sessionIdsByName(sessions, stored))
    const renames = new Map([...storedRenames, ...findRenames(before, ids)])
    const shown = Object.values(bindingsRef.current)
    if (renames.size > 0) followRenames(renames, storedRenames)
    const live = new Set(sessions.map(s => s.name))
    const isFollowed = (session: string) => renames.has(session) && !shown.includes(renames.get(session)!)
    const bindings = Object.fromEntries(Object.entries(bindingsRef.current).filter(([, session]) => !isFollowed(session)))
    const bound = new Set(Object.values(bindings).filter(Boolean))
    const drafted = [...before.keys(), ...missRef.current.keys()].filter(name => !live.has(name) && !renames.has(name) && getChatSession(name).draft.trim())
    const { next, dead } = stepSessionMisses(missRef.current, new Set([...bound, ...drafted]), live)
    // The next poll can be 30 s away, and a Chat of an ended session is empty until then.
    if (next.size > 0) setTimeout(() => void refreshSessionsRef.current(), SECOND_LOOK_MS)
    missRef.current = new Map([...next, ...dead.map(session => [session, 1] as const)])
    const missing = [...before].filter(([name]) => missRef.current.has(name))
    sessionIdsRef.current = new Map([...missing, ...ids])
    saveSessionIds(projectName, sessionIdsRef.current)
    for (const session of dead) {
      closeEnded(session, before.get(session)).catch(err => console.warn(`[sessions] cannot tell if ${session} comes back:`, err))
    }
  }, [projectName, closeEnded, followRenames])

  // Sessions take the project root, never the worktree: a new session starts there.
  const data = useWorkspaceData({
    projectName, projectPath, worktree,
    onSessionsAnswer: reconcileSessions,
    onSessionChange,
    onRenamed,
    onAttachSession,
    badgesBySession, sessionWaits, ackSession,
  })
  const { liveSessionHandles, projectSessions } = data.sessions
  const { sessionsLoaded, sessionsError } = data
  useEffect(() => { refreshSessionsRef.current = data.sessions.refresh })

  const panelResources = useMemo<WorkspacePanelResources>(() => ({
    fileTree: {
      data: fileTreeHook.data,
      expandDir: fileTreeHook.expandDir,
      patchTree: fileTreeHook.patchTree,
      refresh: fileTreeHook.refresh,
      clearLoadedDirs: fileTreeHook.clearLoadedDirs,
    },
    history: { data: history.data, loading: history.loading, refresh: history.refresh },
  }), [
    fileTreeHook.data, fileTreeHook.expandDir, fileTreeHook.patchTree,
    fileTreeHook.refresh, fileTreeHook.clearLoadedDirs,
    history.data, history.loading, history.refresh,
  ])

  // Not through the controller of FilesPanel, which unmounts with a collapsed section or a hidden
  // dock.
  const expandDir = fileTreeHook.expandDir
  const revealParents = useCallback(async (path: string) => {
    const parts = path.split('/')
    for (let i = 1; i < parts.length; i++) {
      await expandDir(parts.slice(0, i).join('/'))
    }
  }, [expandDir])

  // Read through a ref, so that the commands keep their identity.
  const latestRef = useRef({
    activeSession, activeEditorTabId, focusTarget, showSearch, isMobile,
    liveSessionHandles, layout, mobilePane, panelLayout,
    terminalBindings, activeGroupId, activeEditorId, activeTerminalId,
    sessions: sessionsLoaded ? projectSessions : null,
  })
  useEffect(() => {
    latestRef.current = {
      activeSession, activeEditorTabId, focusTarget, showSearch, isMobile,
      liveSessionHandles, layout, mobilePane, panelLayout,
      terminalBindings, activeGroupId, activeEditorId, activeTerminalId,
      sessions: sessionsLoaded ? projectSessions : null,
    }
  })

  const revealTerminalColumn = useCallback(() => {
    if (latestRef.current.isMobile) setMobilePane('terminal')
    else updateLayout({ showRightPanel: true })
  }, [setMobilePane, updateLayout])

  // A second click pins a preview. It never rebinds an existing terminal.
  const clickSession = useCallback((name: string) => {
    if (name.startsWith(STARTING_SESSION_PREFIX)) return
    const action = resolveSessionClick(name, latestRef.current.terminalBindings)
    if (action.kind === 'focus') {
      const groupId = groupForInstance(action.terminalId)
      setActiveGroupTab(groupId, action.terminalId)
      pinTab(groupId, action.terminalId)
    } else {
      openBoundTerminalRouted(name, true)
    }
    revealTerminalColumn()
  }, [setActiveGroupTab, pinTab, groupForInstance, openBoundTerminalRouted, revealTerminalColumn])

  const openBeside = useCallback((name: string) => {
    if (name.startsWith(STARTING_SESSION_PREFIX)) return
    const { terminalBindings: bindings } = latestRef.current
    const action = resolveOpenBeside(name, bindings)
    if (action.kind === 'focus') {
      setActiveGroupTab(groupForInstance(action.terminalId), action.terminalId)
    } else {
      const newGroupId = splitGroup(resolveTarget(), 'right', false)
      openBoundTerminalTab(newGroupId, name)
    }
    revealTerminalColumn()
  }, [setActiveGroupTab, groupForInstance, splitGroup, openBoundTerminalTab, resolveTarget, revealTerminalColumn])

  // The row of an old list waits for the current one: its session can have ended, and its name can
  // be that of another one now. The next act of the user takes its place.
  const [heldRow, setHeldRow] = useState<{ row: AgentSession; beside: boolean } | null>(null)
  const openRow = useCallback((row: AgentSession, beside = false) => {
    const { sessions } = latestRef.current
    if (row.createdAt && !sessions) { setHeldRow({ row, beside }); return }
    const name = nameNow(row, sessions ?? [])
    if (name === undefined) toast.message(`The session ${row.name} has ended`)
    else if (beside) openBeside(name)
    else clickSession(name)
  }, [clickSession, openBeside])
  useEffect(() => {
    if (!heldRow) return
    // A second session key already holds its own row when this listener gets it.
    const release = () => setHeldRow(now => (now === heldRow ? null : now))
    if (sessionsLoaded) {
      release()
      openRow(heldRow.row, heldRow.beside)
      return
    }
    if (sessionsError) {
      release()
      toastFailure(`open ${heldRow.row.name}`, sessionsError)
      return
    }
    window.addEventListener('pointerdown', release, true)
    window.addEventListener('keydown', release, true)
    return () => {
      window.removeEventListener('pointerdown', release, true)
      window.removeEventListener('keydown', release, true)
    }
  }, [heldRow, sessionsLoaded, sessionsError, openRow])

  const detachSession = useCallback((): boolean => {
    const { activeSession: s, activeTerminalId: tid } = latestRef.current
    if (!s || !tid) return false
    bindTerminal(tid, '')
    return true
  }, [bindTerminal])

  useEffect(() => { attachSessionRef.current = clickSession }, [clickSession])

  // The flat flags lead, and the tree follows here before the paint, so no path that shows a
  // sidebar has to know the tree. 0 when unmounted: no scaling.
  const rootElement = useCallback((): HTMLElement | null => {
    if (typeof document === 'undefined') return null
    const id = latestRef.current.panelLayout.desktop.id
    const escaped = window.CSS?.escape ? window.CSS.escape(id) : id
    const el = document.querySelector(`[data-node-id="${escaped}"]`)
    return el instanceof HTMLElement ? el : null
  }, [])
  const measureRootWidth = useCallback((): number => rootElement()?.clientWidth ?? 0, [rootElement])
  useLayoutEffect(() => {
    setPanelLayout((prev) => modelSetDockVisible(prev, layout.showSidebar, measureRootWidth()))
  }, [layout.showSidebar, setPanelLayout, measureRootWidth])
  useLayoutEffect(() => {
    setPanelLayout((prev) => modelSetActivityVisible(prev, layout.showRightPanel, measureRootWidth()))
  }, [layout.showRightPanel, setPanelLayout, measureRootWidth])

  // Before the paint, or a project switch shows the old sizes. `isMobile` is a dep: the breakpoint
  // swaps the root without a remount. No loop: the relayout never changes the size of the observed
  // root.
  useLayoutEffect(() => {
    if (isMobile) return
    const el = rootElement()
    if (!el) return
    let raf: number | null = null
    const apply = () => {
      raf = null
      setPanelLayout((prev) => modelRelayoutToViewport(prev, el.clientWidth, el.clientHeight))
    }
    apply()
    const schedule = () => { if (raf == null) raf = requestAnimationFrame(apply) }
    const observer = new ResizeObserver(schedule)
    observer.observe(el)
    return () => { observer.disconnect(); if (raf != null) cancelAnimationFrame(raf) }
  }, [isMobile, rootElement, setPanelLayout])

  // Only a side whose flag did not change since the last run: a changed flag belongs to the mirror
  // above. Else the two effects revert each other forever ("Maximum update depth").
  const lastMirroredFlags = useRef({ left: layout.showSidebar, right: layout.showRightPanel })
  useLayoutEffect(() => {
    const vis = sidebarVisibility(panelLayout.desktop)
    const last = lastMirroredFlags.current
    let nextLeft = layout.showSidebar
    let nextRight = layout.showRightPanel
    if (last.left === layout.showSidebar && vis.left !== layout.showSidebar) { updateLayout({ showSidebar: vis.left }); nextLeft = vis.left }
    if (last.right === layout.showRightPanel && vis.right !== layout.showRightPanel) { updateLayout({ showRightPanel: vis.right }); nextRight = vis.right }
    lastMirroredFlags.current = { left: nextLeft, right: nextRight }
  }, [panelLayout.desktop, layout.showSidebar, layout.showRightPanel, updateLayout])

  // `mobilePane` leads, and the tree follows here.
  useLayoutEffect(() => {
    setPanelLayout((prev) => modelSetActiveDock(prev, mobilePaneToDock(mobilePane)))
  }, [mobilePane, setPanelLayout])

  // From the tree and not from `showRightPanel`: a terminal can be outside the right sidebar.
  const terminalVisible = useMemo(() => {
    if (!activeTerminalId) return false
    return isMobile
      ? mobilePane === 'terminal'
      : visibleTerminalIds(panelLayout.desktop).includes(activeTerminalId)
  }, [isMobile, mobilePane, activeTerminalId, panelLayout.desktop])
  const attachedProject = projectSessions.find(s => s.name === activeSession)?.project ?? projectName
  useEffect(() => {
    if (!onVisibilityReport) return
    onVisibilityReport({ projectName: attachedProject, attachedSession: activeSession || null, terminalVisible })
  }, [onVisibilityReport, attachedProject, activeSession, terminalVisible])

  const activeGroupTabInstance = useCallback((tabId: string): { groupId: string; instanceId: string } | null => {
    const groupId = resolveTarget()
    const t = editorTabsInGroup(latestRef.current.panelLayout.desktop, groupId).find((x) => x.kind === 'editor' && x.tabId === tabId)
    return t ? { groupId, instanceId: t.instanceId } : null
  }, [resolveTarget])

  const rawActions = useMemo<WorkspaceRawActions>(() => ({
    setActiveTab: (tab: string) => {
      const hit = activeGroupTabInstance(tab)
      if (hit) setActiveGroupTab(hit.groupId, hit.instanceId)
    },
    setMobilePane,
    updateLayout,
    openPreviewTab: (path: string) => previewFileRouted(path),
    openPreviewDiffTabByIdIn: (instanceId: string, tabId: string) => previewDiffInGroup(groupForInstance(instanceId), tabId),
    setJumpRequest,
    setShowSearch,
    filesRef,
  }), [
    activeGroupTabInstance, setActiveGroupTab, setMobilePane, updateLayout,
    previewFileRouted, previewDiffInGroup,
    groupForInstance, filesRef,
  ])

  // On a touch device the focus opens the keyboard.
  const focusEditor = useCallback((path: string) => {
    if (!isTouch) setJumpRequest({ key: newRequestKey(), path })
  }, [isTouch])

  // The file can load late or never: after the next act of the user it must not take the focus.
  useEffect(() => {
    if (!jumpRequest || jumpRequest.keepFocus) return
    const cancel = () => setJumpRequest(now => (now !== jumpRequest ? now : now.instanceId ? { ...now, keepFocus: true } : null))
    window.addEventListener('pointerdown', cancel, true)
    window.addEventListener('keydown', cancel, true)
    return () => {
      window.removeEventListener('pointerdown', cancel, true)
      window.removeEventListener('keydown', cancel, true)
    }
  }, [jumpRequest])

  const openFile = useCallback((path: string) => {
    openFileRouted(path)
    setSelectedFilePath(path)
    setMobilePane('editor')
    if (!isTyping()) focusEditor(path) // Some callers waited for the server first.
  }, [openFileRouted, setMobilePane, focusEditor])

  const previewFile = useCallback((path: string) => {
    previewFileRouted(path)
    setSelectedFilePath(path)
    setMobilePane('editor')
    focusEditor(path)
    void revealParents(path)
  }, [previewFileRouted, revealParents, setMobilePane, focusEditor])

  // The jump names the opened instance: two tabs can share the buffer of one path, and only this
  // one may take the jump.
  const openFileAtLine = useCallback((path: string, line: number) => {
    const instanceId = openFileAtLineRouted(path)
    setSelectedFilePath(path)
    setMobilePane('editor')
    void revealParents(path)
    if (instanceId) setJumpRequest({ key: newRequestKey(), path, line, instanceId })
  }, [openFileAtLineRouted, revealParents, setMobilePane])

  const followLink = useCallback(({ path, line, anchor, keepFocus }: FileLink) => {
    const instanceId = openLinkRouted(path, isMarkdownFile(path) ? { previewMode: 'preview' } : undefined)
    setSelectedFilePath(path)
    setMobilePane('editor')
    if (line === undefined && anchor === undefined) {
      if (!keepFocus && !isTyping()) focusEditor(path)
      return
    }
    void revealParents(path)
    if (instanceId) setJumpRequest({ key: newRequestKey(), path, line, anchor, instanceId, keepFocus })
  }, [openLinkRouted, revealParents, setMobilePane, focusEditor])

  // Does not reveal the file in the Explorer.
  const openDiff = useCallback((path: string, opts?: { preview?: boolean; base?: string; compare?: string }) => {
    const tabId = diffTabId(path, opts?.base, opts?.compare)
    const pinned = opts?.preview === false
    if (latestRef.current.activeEditorTabId === tabId) {
      if (pinned) {
        const hit = activeGroupTabInstance(tabId)
        if (hit) pinTab(hit.groupId, hit.instanceId)
      }
      setMobilePane('editor')
      return
    }
    if (pinned) openDiffRouted(tabId)
    else previewDiffRouted(tabId)
    setMobilePane('editor')
  }, [activeGroupTabInstance, openDiffRouted, pinTab, previewDiffRouted, setMobilePane])

  const openDiffTabId = useCallback((tabId: string, opts?: { preview?: boolean }) => {
    if (opts?.preview === false) openDiffRouted(tabId)
    else previewDiffRouted(tabId)
    setMobilePane('editor')
  }, [openDiffRouted, previewDiffRouted, setMobilePane])

  const closeTab = useCallback((tab: string) => {
    const hit = activeGroupTabInstance(tab)
    if (hit) closeGroupTab(hit.groupId, hit.instanceId)
  }, [closeGroupTab, activeGroupTabInstance])

  const selectTab = useCallback((tab: string, id?: string) => {
    if (id) { setActiveGroupTab(groupForInstance(id), id) }
    else { const hit = activeGroupTabInstance(tab); if (hit) setActiveGroupTab(hit.groupId, hit.instanceId) }
    if (isFileTab(tab)) {
      setSelectedFilePath(tab)
      focusEditor(tab)
    }
  }, [setActiveGroupTab, groupForInstance, activeGroupTabInstance, focusEditor])

  const openToSide = useCallback((path: string, side: SplitSide = 'right') => {
    if (!isFileTab(path)) return
    const newGroupId = splitGroup(resolveTarget(), side, false)
    openFileInGroup(newGroupId, path)
    setSelectedFilePath(path)
    setMobilePane('editor')
    focusEditor(path)
    void revealParents(path)
  }, [splitGroup, openFileInGroup, revealParents, resolveTarget, setMobilePane, focusEditor])

  const retargetPaths = useCallback((oldPath: string, newPath: string, wt: string | null) => {
    if (!retargetTabPaths(oldPath, newPath, wt)) return
    setSelectedFilePath(prev => {
      if (prev === oldPath) return newPath
      if (prev && prev.startsWith(oldPath + '/')) return newPath + prev.slice(oldPath.length)
      return prev
    })
  }, [retargetTabPaths])

  const deletePath = useCallback((path: string, wt: string | null) => {
    if (!onDeletePath(path, wt)) return
    setSelectedFilePath(prev => {
      if (prev === path || (prev && prev.startsWith(path + '/'))) return null
      return prev
    })
  }, [onDeletePath])

  // The session keeps running. `passive`: it closes with no act of the user.
  const closePane = useCallback((id: string, passive?: boolean) => {
    closeGroupTab(groupForInstance(id), id, passive)
  }, [closeGroupTab, groupForInstance])

  const pinFocusedTab = useCallback((id: string) => {
    pinTab(groupForInstance(id), id)
  }, [pinTab, groupForInstance])

  // Buffered: a Files panel that is not mounted yet drains it when it registers.
  const expandFolderInFiles = useCallback((path: string) => {
    revealKeyRef.current += 1
    revealBufferRef.current = { path, key: revealKeyRef.current }
    if (latestRef.current.isMobile) setMobilePane('files')
    else updateLayout({ showSidebar: true, showExplorer: true })
    controllersRef.current.drainReveal()
  }, [setMobilePane, updateLayout])

  const listedCheckout = useCallback((folder: string) => findCheckout(folder, projectPath, worktrees), [projectPath, worktrees])
  const openChanges = useCallback((checkout: string, agent: string) => {
    const target = checkout === projectPath ? null : checkout
    setCompare(compareKey(projectName, target), { mode: target !== null, base: null, head: WORKING_TREE, commit: null, reveal: true, roomy: true, agent })
    onWorktreeSelect(target)
    updateLayout({ showSidebar: true, showChanges: true })
    const from = latestRef.current.mobilePane
    setMobilePane('files', from === 'files' ? undefined : from)
  }, [projectName, projectPath, onWorktreeSelect, updateLayout, setMobilePane])

  // The list can come after the click, and it can lack a new worktree.
  const wantedChangesRef = useRef<{ folder: string; agent: string; selected: string | null } | null>(null)
  const [answered, setAnswered] = useState<object | null>(null)
  const showChangesOf = useCallback((folder: string, agent: string) => {
    const checkout = listedCheckout(folder)
    if (checkout && worktrees.length > 0) {
      wantedChangesRef.current = null
      openChanges(checkout, agent)
      return
    }
    const wanted = { folder, agent, selected: activeWorktree }
    wantedChangesRef.current = wanted
    void refreshWorktrees().then(() => setAnswered(wanted))
  }, [listedCheckout, openChanges, worktrees, activeWorktree, refreshWorktrees])
  useEffect(() => {
    const wanted = wantedChangesRef.current
    if (!wanted) return
    const checkout = listedCheckout(wanted.folder)
    if ((!checkout || worktrees.length === 0) && answered !== wanted) return
    wantedChangesRef.current = null
    if (activeWorktree !== wanted.selected) return // A later selection stays.
    if (checkout) openChanges(checkout, wanted.agent)
    else toast.error(`No listed checkout of this project has the folder ${wanted.folder}`)
  }, [answered, listedCheckout, openChanges, worktrees, activeWorktree])

  const setFilesMode = useCallback((mode: 'tree' | 'search') => {
    updateLayout({ showTextSearch: mode === 'search', showSidebar: true, showExplorer: true })
  }, [updateLayout])

  const showQuickOpen = useCallback(() => { setShowSearch(true) }, [])

  // The FOCUSED surface, not only an open tab: Cmd+W in an editor must not close the tasks tab of
  // another group.
  const mainShowsTasks = useCallback((): boolean => {
    const { isMobile: mobile, mobilePane: pane, focusTarget: focus } = latestRef.current
    return mobile ? pane === 'tasks' : focus === 'tasks'
  }, [])

  const closeTasks = useCallback(() => {
    if (latestRef.current.isMobile) { setMobilePane('editor'); return }
    const g = groupOf(latestRef.current.panelLayout.desktop, TASKS_INSTANCE_ID)
    if (g) closeGroupTab(g, TASKS_INSTANCE_ID)
  }, [setMobilePane, closeGroupTab])

  const showTasks = useCallback((groupId: string) => {
    const tree = latestRef.current.panelLayout.desktop
    const g = groupOf(tree, TASKS_INSTANCE_ID)
    if (!g) { openTasksTab(groupId); return }
    setActiveGroupTab(g, TASKS_INSTANCE_ID)
    const right = regionsOf(tree).right
    if (right && groupOf(right, TASKS_INSTANCE_ID) && !latestRef.current.layout.showRightPanel) {
      updateLayout({ showRightPanel: true })
    }
  }, [updateLayout, openTasksTab, setActiveGroupTab])

  useEffect(() => {
    if (!attachIntent || !clearAttachIntent) return
    if (attachIntent.projectName !== projectName) return
    // Before the first poll the list is empty, and the intent would be lost.
    if (!sessionsLoaded) return
    const { sessionName, taskId } = attachIntent
    if (sessionName && liveSessionHandles.has(sessionName)) {
      showChatEnd(sessionName) // What is new is at the end.
      clickSession(sessionName)
      clearAttachIntent()
      return
    }
    if (taskId) {
      wantTask(projectName, taskId)
      if (isMobile) setMobilePane('tasks'); else showTasks(resolveTarget())
      clearAttachIntent()
      return
    }
    // A page that comes back from the background has an old list: the tapped session can be newer.
    // The refresh on wake brings it, so give up only after a while.
    const timer = setTimeout(() => {
      toast(`Cannot find the session ${sessionName}`)
      clearAttachIntent()
    }, attachIntent.token + ATTACH_INTENT_MS - Date.now())
    return () => clearTimeout(timer)
  }, [attachIntent, clearAttachIntent, projectName, sessionsLoaded, liveSessionHandles, clickSession, isMobile, setMobilePane, showTasks, resolveTarget])

  // Absent: open. Focused: close. Else focus it, and show a hidden right sidebar, or a tab that
  // nobody sees has the focus.
  const toggleTasks = useCallback(() => {
    if (latestRef.current.isMobile) {
      if (mainShowsTasks()) setMobilePane('editor'); else setMobilePane('tasks')
      return
    }
    if (mainShowsTasks()) closeTasks(); else showTasks(resolveTarget())
  }, [setMobilePane, mainShowsTasks, closeTasks, showTasks, resolveTarget])

  const closeFocusedSurface = useCallback((): boolean => {
    const { showSearch: search, focusTarget: focus, activeEditorTabId: tab, activeTerminalId: tid, activeGroupId: gid, panelLayout: pl } = latestRef.current
    if (search) { setShowSearch(false); return true }
    // Cmd+W on an active EMPTY group closes that group, not the focused tab of another one.
    if (gid && groupCount(pl.desktop) > 1 && tabsInGroup(pl.desktop, gid).length === 0) {
      closeGroup(gid); return true
    }
    // Never fall through to the editor path, also when the terminal closed before the key: it would
    // close a file tab.
    if (focus === 'terminal') { if (tid) closePane(tid); return true }
    if (focus === 'tasks') { closeTasks(); return true }
    if (focus === 'editor' && tab) { closeTab(tab); return true }
    if (tab) { closeTab(tab); return true }
    if (detachSession()) return true
    return true
  }, [detachSession, closeTab, closeTasks, closePane, closeGroup])

  // `toggleDock` and `toggleActivity` change only the flat flags, and the effect above brings them
  // to the tree.
  const toggleDock = useCallback(() => {
    updateLayout({ showSidebar: !latestRef.current.layout.showSidebar })
  }, [updateLayout])
  const toggleActivity = useCallback(() => {
    updateLayout({ showRightPanel: !latestRef.current.layout.showRightPanel })
  }, [updateLayout])
  const collapsePanel = useCallback((panel: PanelId, collapsed: boolean) => {
    setPanelLayout((prev) => modelCollapsePanel(prev, panel, collapsed))
  }, [setPanelLayout])
  const showHistory = useCallback(() => {
    setSessionTab('history')
    collapsePanel('sessions', false)
    if (latestRef.current.isMobile) setMobilePane('files', latestRef.current.mobilePane)
    else updateLayout({ showRightPanel: true })
  }, [collapsePanel, setMobilePane, updateLayout])
  const resizeSplitChild = useCallback((splitId: string, childId: string, basis: number, options?: ResizeSplitOptions) => {
    setPanelLayout((prev) => modelResizeSplitChild(prev, splitId, childId, basis, options))
  }, [setPanelLayout])
  const resetLayout = useCallback(() => {
    setPanelLayout((prev) => modelResetLayout(prev))
  }, [setPanelLayout])
  const setAutocomplete = useCallback((enabled: boolean) => {
    updateLayout({ autocompleteEnabled: enabled })
  }, [updateLayout])

  const commands = useMemo<WorkspaceCommands>(() => ({
    openFile, previewFile, openFileAtLine, followLink, openDiff, openDiffTabId, selectTab,
    saveFile, forceSave, acceptDisk,
    updateDraft: updateFileDraft, updateViewport: updateFileViewport,
    retargetPaths, deletePath,
    openToSide, closePane, focusPane, movePane, moveLeafToEdge,
    splitGroup, closeGroup, setActiveGroup, pinTab: pinFocusedTab,
    moveTab, moveTabToSplit, moveGroup,
    clickSession, openRow,
    setSelectedFilePath, setExplorerFocusedPath, setFocusTarget,
    expandFolderInFiles, showChangesOf, showHistory, setFilesMode, showQuickOpen, closeFocusedSurface,
    toggleTasks, showTasks,
    collapsePanel, resizeSplitChild, toggleDock, toggleActivity,
    resetLayout, setTabView, setAutocomplete, toggleSeparateKinds,
    actions: rawActions,
  }), [
    openFile, previewFile, openFileAtLine, followLink, openDiff, openDiffTabId, selectTab,
    saveFile, forceSave, acceptDisk, updateFileDraft, updateFileViewport, retargetPaths, deletePath,
    openToSide, closePane, focusPane, movePane, moveLeafToEdge,
    splitGroup, closeGroup, setActiveGroup, pinFocusedTab,
    moveTab, moveTabToSplit, moveGroup,
    clickSession, openRow, setFocusTarget,
    expandFolderInFiles, showChangesOf, showHistory, setFilesMode, showQuickOpen, closeFocusedSurface,
    toggleTasks, showTasks,
    collapsePanel, resizeSplitChild, toggleDock, toggleActivity,
    resetLayout, setTabView, setAutocomplete, toggleSeparateKinds, rawActions,
  ])

  const env = useMemo<WorkspaceEnv>(() => ({
    project: { name: projectName, path: projectPath, worktree, effectivePath },
    viewport: { isMobile, isLandscape, isTouch },
    projects, activeProject, worktrees, activeWorktree,
    badgesByProject, attentionTaskIds,
    projectSessionCounts, notificationBell, notice, usageIndicator,
    selectProject: onProjectSelect,
    selectWorktree: onWorktreeSelect,
    reorderProjects: onProjectReorder,
    removeProject: onProjectRemove,
    addProject: onAddProject,
    openSchedules: onOpenSchedules,
    markAllRead: onMarkAllRead,
  }), [
    projectName, projectPath, worktree, effectivePath, isMobile, isLandscape, isTouch,
    projects, activeProject, worktrees, activeWorktree, badgesByProject,
    attentionTaskIds, projectSessionCounts, notificationBell, notice, usageIndicator,
    onProjectSelect, onWorktreeSelect,
    onProjectReorder, onProjectRemove, onAddProject, onOpenSchedules, onMarkAllRead,
  ])

  const selection = useMemo<WorkspaceSelection>(() => ({
    activeGroupId, activeEditorTab, activeEditorTabId, activeSession,
    terminalBindings, focusedPane,
    activeEditorId, activeTerminalId,
    selectedFilePath, explorerFocusedPath, focusTarget, recentFiles, showSearch,
  }), [
    activeGroupId, activeEditorTab, activeEditorTabId, activeSession,
    terminalBindings, focusedPane,
    activeEditorId, activeTerminalId,
    selectedFilePath, explorerFocusedPath, focusTarget, recentFiles, showSearch,
  ])

  // Changes at each keystroke: only the editor body may subscribe.
  const editorBuffers = useMemo<WorkspaceEditorBuffers>(
    () => ({ files, jumpRequest }), [files, jumpRequest],
  )
  // Changes only when a tab becomes dirty, clean or conflicted.
  const editorTabs = useMemo<WorkspaceEditorTabs>(
    () => ({ dirtyTabs, conflictTabs }), [dirtyTabs, conflictTabs],
  )

  const layoutValue = useMemo<WorkspaceLayoutContextValue>(() => ({
    layout, mobilePane, mobileBack, panelLayout,
  }), [layout, mobilePane, mobileBack, panelLayout])

  return (
    <WorkspaceEnvContext.Provider value={env}>
      <WorkspaceDataContext.Provider value={data}>
        <WorkspacePanelResourcesContext.Provider value={panelResources}>
          <WorkspaceControllersContext.Provider value={registry}>
            <WorkspaceCommandsContext.Provider value={commands}>
              <WorkspaceLayoutContext.Provider value={layoutValue}>
                <WorkspaceSelectionContext.Provider value={selection}>
                  <WorkspaceEditorTabsContext.Provider value={editorTabs}>
                    <WorkspaceEditorBuffersContext.Provider value={editorBuffers}>
                      {children}
                    </WorkspaceEditorBuffersContext.Provider>
                  </WorkspaceEditorTabsContext.Provider>
                </WorkspaceSelectionContext.Provider>
              </WorkspaceLayoutContext.Provider>
            </WorkspaceCommandsContext.Provider>
          </WorkspaceControllersContext.Provider>
        </WorkspacePanelResourcesContext.Provider>
      </WorkspaceDataContext.Provider>
    </WorkspaceEnvContext.Provider>
  )
}
