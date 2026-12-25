import { addToDraft } from '../chat/addToDraft'
import { newRequestKey } from '../lib/takeRequest'
import { useState, useCallback, useEffect, useRef, useMemo, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { isDiffTab, isFileTab } from '../hooks/workspaceTypes'
import type { UseVoiceReturn } from '../hooks/useVoice'
import { isPreviewableFile } from '../lib/binaryFiles'
import { hasChat, showsChat, useAgentView } from '../chat/agentView'
import { ComposeTray } from '../components/ComposeTray'
import {
  GlobalVoiceControl, resolveVoiceTarget, instanceFromTarget, targetContextOf,
  type VoiceInstance,
} from '../components/GlobalVoiceControl'
import { FileSearch } from './WorkspaceSearch'
import type { SearchEntry } from './WorkspaceSearch'
import { DesktopPanelTreeLayout } from './DesktopPanelTreeLayout'
import { MobilePanelProjection } from './MobilePanelProjection'
import { ShortcutSheet } from './ShortcutSheet'
import type { Project } from '../types'
import type { SessionWait } from './sessionGroups'
import type { WorkspaceVisibilityReport, AttachSessionIntent } from './visibility'
import type { AttentionBadge, AttentionTaskIds } from '../hooks/useAttention'
import { useWorkspaceKeyboard } from './useWorkspaceKeyboard'
import { chatOwner } from '../chat/sessionStore'
import { useWorkspaceVoice, type VoiceInsert } from './useWorkspaceVoice'
import type { WorktreeInfo } from '../hooks/useProjectWorktrees'
import { WorkspaceProvider } from './WorkspaceProvider'
import { editorInstancesInOrder, shownGroups, terminalInstancesInOrder, editorTabView } from './panelLayoutModel'
import type { Quote } from './context'
import {
  useWorkspaceEnv, useWorkspaceSelection, useWorkspaceLayout, useWorkspaceCommands,
  useWorkspaceDataContext, WorkspaceVoiceContext, type WorkspaceVoiceSurface,
} from './context'

type WorkspaceProps = {
  projectName: string
  projectPath: string
  worktree?: string | null
  worktrees: WorktreeInfo[]
  isListCurrent: boolean
  activeWorktree: string | null
  onWorktreeSelect: (slug: string | null) => void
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
  // App-owned: a chat take goes on while this workspace remounts for another project.
  voice: UseVoiceReturn
  voiceSlot?: HTMLElement | null
}

export function Workspace({ voice, voiceSlot, ...props }: WorkspaceProps) {
  return (
    <WorkspaceProvider {...props}>
      <WorkspaceScreen voice={voice} voiceSlot={voiceSlot} />
    </WorkspaceProvider>
  )
}

function WorkspaceScreen({ voice, voiceSlot }: Pick<WorkspaceProps, 'voice' | 'voiceSlot'>) {
  const env = useWorkspaceEnv()
  const selection = useWorkspaceSelection()
  const { layout, mobilePane, panelLayout } = useWorkspaceLayout()
  const commands = useWorkspaceCommands()
  const actions = commands.actions

  const { name: projectName, worktree } = env.project
  const { isMobile } = env.viewport
  const { activeEditorTabId, activeSession, recentFiles, showSearch, focusedPane } = selection

  const rootRef = useRef<HTMLDivElement>(null)

  const [showShortcutSheet, setShowShortcutSheet] = useState(false)
  const [editorInsert, setEditorInsert] = useState<VoiceInsert | null>(null)
  const [terminalSend, setTerminalSend] = useState<VoiceInsert | null>(null)

  // On the desktop the FOCUSED surface: an editor can be visible beside the tasks.
  const showingTasks = isMobile ? mobilePane === 'tasks' : focusedPane.kind === 'tasks'

  const activeFilePath = !showingTasks && isFileTab(activeEditorTabId) ? activeEditorTabId : null
  const activeDiffTab = !showingTasks && isDiffTab(activeEditorTabId)
  const isPreviewable = !!activeFilePath && isPreviewableFile(activeFilePath)
  const activeEditorPreviewMode = editorTabView(selection.activeEditorTab).previewMode

  // The tray below goes away with this screen, and its run with it.
  const { closeTray } = voice
  useEffect(() => closeTray, [closeTray])

  const agentView = useAgentView()
  const { projectSessions } = useWorkspaceDataContext().sessions
  const inChat = useCallback(
    (sessionName: string) => showsChat(agentView, projectSessions.find(s => s.name === sessionName)),
    [agentView, projectSessions],
  )
  const showEditor = useCallback((filePath: string, instanceId: string) => {
    commands.selectTab(filePath, instanceId)
    actions.setMobilePane('editor')
  }, [commands, actions])
  const voiceBridge = useWorkspaceVoice({
    voice,
    activeEditorId: selection.activeEditorId,
    activeTerminalId: selection.activeTerminalId,
    activeFilePath, attachedSession: activeSession,
    activeDiffTab, isPreviewable, activePreviewMode: activeEditorPreviewMode, showingTasks,
    tree: panelLayout.desktop,
    terminalBindings: selection.terminalBindings,
    inChat,
    setEditorInsert, setTerminalSend,
    showTerminal: commands.clickSession,
    showEditor,
  })

  const quote = useMemo<Quote | null>(() => {
    const tree = panelLayout.desktop
    const isShown = (id: string) => !isMobile && shownGroups(tree).some(group => group.activeTab === id)
    const sessionOf = (id: string) => selection.terminalBindings[id] ?? ''
    // A shell can run each line of a paste.
    const agents = terminalInstancesInOrder(tree).filter(id => hasChat(projectSessions.find(s => s.name === sessionOf(id))?.provider))
    const last = agents.find(id => id === selection.activeTerminalId)
    const id = last && isShown(last) ? last : agents.find(isShown) ?? last
    if (!id) return null
    const session = sessionOf(id)
    return {
      session,
      send: (text) => {
        if (inChat(session)) addToDraft(session, text)
        else setTerminalSend({ text, key: newRequestKey(), instanceId: id })
        commands.clickSession(session)
      },
    }
  }, [panelLayout.desktop, isMobile, selection.activeTerminalId, selection.terminalBindings, projectSessions, inChat, commands])

  const [recentMultiKind, setRecentMultiKind] = useState<'editor' | 'terminal'>('editor')
  if ((focusedPane.kind === 'editor' || focusedPane.kind === 'terminal') && focusedPane.kind !== recentMultiKind) {
    setRecentMultiKind(focusedPane.kind)
  }

  const editorIds = useMemo(() => editorInstancesInOrder(panelLayout.desktop), [panelLayout.desktop])
  const terminalIds = useMemo(() => terminalInstancesInOrder(panelLayout.desktop), [panelLayout.desktop])

  const voiceTarget = useMemo(() => resolveVoiceTarget({
    editorIds, terminalIds,
    tree: panelLayout.desktop,
    terminalBindings: selection.terminalBindings,
    showingTasks,
    activeEditorId: selection.activeEditorId,
    activeTerminalId: selection.activeTerminalId,
    recentMultiKind,
  }), [editorIds, terminalIds, panelLayout.desktop, selection.terminalBindings, showingTasks, selection.activeEditorId, selection.activeTerminalId, recentMultiKind])

  // Through a ref, so that the handler keeps its identity.
  const idleTargetRef = useRef<VoiceInstance | null>(voiceTarget.target)
  useEffect(() => { idleTargetRef.current = voiceTarget.target })
  const recordVoiceTarget = useCallback(() => {
    const t = idleTargetRef.current
    if (t) voiceBridge.record(targetContextOf(t))
  }, [voiceBridge])

  const retargetVoice = useCallback((inst: VoiceInstance) => {
    voice.retarget(targetContextOf(inst))
  }, [voice])

  // During a take the target is that of the run, not the live default.
  const voiceDisplayTarget = voice.state === 'idle' ? voiceTarget.target : instanceFromTarget(voice.target)

  const chatTake = voice.target?.surface === 'chat' ? voice.target.owner!.name : null
  const failedTake = voice.failure?.target.owner?.name ?? null
  const voiceSurface = useMemo<WorkspaceVoiceSurface>(() => ({
    editor: {
      eligible: voiceBridge.editorVoiceEligible,
      capability: voice.capability, state: voice.state,
      onRecord: voiceBridge.recordEditor, onStop: voice.stop, onOpen: voiceBridge.openEditorCompose,
    },
    terminal: {
      eligible: voiceBridge.terminalVoiceEligible,
      capability: voice.capability, state: voice.state,
      onRecord: voiceBridge.recordTerminal, onStop: voice.stop, onOpen: voiceBridge.openTerminalCompose,
    },
    chat: {
      available: voice.capability.status === 'ready',
      state: voice.state,
      elapsedMs: voice.elapsedMs,
      session: chatTake,
      failure: voice.failure && {
        session: failedTake!, message: voice.failure.message, retryable: voice.failure.retryable,
      },
      onRecord: sessionName => voiceBridge.record({ surface: 'chat', owner: chatOwner(sessionName) }),
      onStop: voice.stop, onDiscard: voice.discard, onRetry: voice.retry,
    },
    editorInsert,
    terminalSend,
    quote,
  }), [voiceBridge, voice, chatTake, failedTake, editorInsert, terminalSend, quote])

  const handleToggleTextSearch = useCallback(() => {
    actions.updateLayout({ showTextSearch: !layout.showTextSearch, showSidebar: true, showExplorer: true })
  }, [actions, layout.showTextSearch])

  const { lockCloseShortcut } = useWorkspaceKeyboard({
    canTogglePreview: isPreviewable,
    editorVoiceEligible: voiceBridge.editorVoiceEligible,
    terminalVoiceEligible: voiceBridge.terminalVoiceEligible,
    recordEditor: voiceBridge.recordEditor,
    recordTerminal: voiceBridge.recordTerminal,
    voice,
    onToggleTextSearch: handleToggleTextSearch,
    onToggleShortcutSheet: () => setShowShortcutSheet(v => !v),
  })

  const handleSearchSelect = useCallback((entry: SearchEntry) => {
    commands.previewFile(entry.path)
  }, [commands])

  const handleSearchOpenToSide = useCallback((entry: SearchEntry) => {
    commands.openToSide(entry.path)
  }, [commands])

  const PanelLayout = isMobile ? MobilePanelProjection : DesktopPanelTreeLayout
  return (
    <WorkspaceVoiceContext.Provider value={voiceSurface}>
      <PanelLayout
        rootRef={rootRef}
        searchOverlay={showSearch ? <FileSearch projectName={projectName} worktree={worktree} recentFiles={recentFiles} onSelect={handleSearchSelect} onOpenToSide={handleSearchOpenToSide} onClose={() => actions.setShowSearch(false)} /> : null}
        onInteractionCapture={() => { void lockCloseShortcut() }}
      />
      <ComposeTray
        target={voiceDisplayTarget}
        instances={voiceTarget.instances}
        onSelectTarget={retargetVoice}
        state={chatTake ? 'idle' : voice.state}
        elapsedMs={voice.elapsedMs}
        appendText={voice.appendText}
        capability={voice.capability}
        availableProviders={voice.availableProviders}
        provider={voice.provider}
        onProviderChange={voice.setProvider}
        formatterAvailable={voice.formatterAvailable}
        autoFormat={voice.autoFormat}
        onAutoFormatChange={voice.setAutoFormat}
        errorMessage={voice.errorMessage}
        notice={voice.notice}
        onRecord={voice.record}
        onStop={voice.stop}
        onConfirm={voiceBridge.handleVoiceConfirm}
        onCopy={voice.copy}
        onClose={voice.discard}
        onRetry={voice.retry}
        onFormat={voice.format}
      />
      {showShortcutSheet && <ShortcutSheet onClose={() => setShowShortcutSheet(false)} />}
      {!isMobile && voiceSlot && createPortal(
        <GlobalVoiceControl
          capability={voice.capability}
          state={voice.state}
          target={voiceDisplayTarget}
          onRecord={recordVoiceTarget}
          onStop={voice.stop}
        />,
        voiceSlot,
      )}
    </WorkspaceVoiceContext.Provider>
  )
}
