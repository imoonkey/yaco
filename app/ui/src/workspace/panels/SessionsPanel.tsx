import {
  useEffect, useMemo, useSyncExternalStore, type ReactNode,
} from 'react'
import { useHistory } from '../../hooks/useApi'
import {
  useWorkspaceEnv, useWorkspaceDataContext,
  useWorkspaceSelection, useWorkspaceCommands, useOptionalWorkspacePanelResources,
} from '../context'
import { useWorkspaceSessionSection } from '../useWorkspaceSessionSection'
import { PANEL_META } from '../panelMeta'
import type { PanelDefinition, PanelHeaderSlots } from '../panelRegistry'

// PanelFrame draws the header beside the body. The body owns the one hook with the state, and gives
// its actions to the header through this store.
let publishedActions: ReactNode = null
const actionListeners = new Set<() => void>()

function publishActions(node: ReactNode): void {
  publishedActions = node
  actionListeners.forEach((listener) => listener())
}

function subscribeActions(listener: () => void): () => void {
  actionListeners.add(listener)
  return () => { actionListeners.delete(listener) }
}

function readActions(): ReactNode {
  return publishedActions
}

export function SessionsPanel() {
  const env = useWorkspaceEnv()
  const data = useWorkspaceDataContext()
  const selection = useWorkspaceSelection()
  const commands = useWorkspaceCommands()

  // A resumed session starts at the project root, never in the selected worktree.
  const { name: projectName, path: projectPath } = env.project
  const { isMobile, isTouch } = env.viewport

  // The history of the provider survives a collapse and a hidden dock. The own hook is for tests
  // without the provider; else it is off.
  const resources = useOptionalWorkspacePanelResources()
  const ownHistory = useHistory(resources ? null : projectName)
  const history = resources?.history ?? ownHistory

  const sessionsMgr = useMemo(() => ({
    loaded: data.sessionsLoaded,
    orderedSessions: data.sessions.orderedSessions,
    projectSessions: data.sessions.projectSessions,
    renaming: data.sessions.renaming,
    pinnedSet: data.sessions.pinnedSet,
    getSessionBadge: data.sessions.getSessionBadge,
    getSessionWait: data.sessions.getSessionWait,
    killSession: data.sessions.killSession,
    handleNewSession: data.sessions.startSession,
    followStart: data.sessions.followStart,
    handleContinueSession: data.sessions.continueSession,
    handleRenameSession: data.sessions.renameSession,
    togglePin: data.sessions.togglePin,
    handlePinnedReorder: data.sessions.reorderPinned,
    markSubtreeRead: data.sessions.markSubtreeRead,
    detachActiveSession: commands.detachSession,
  }), [data.sessions, data.sessionsLoaded, commands.detachSession])

  // A phone shows one terminal, so only its session reads as shown.
  const shownSessions = useMemo(
    () => {
      if (isMobile) return selection.activeSession ? new Set([selection.activeSession]) : new Set<string>()
      return new Set(Object.values(selection.terminalBindings).filter(Boolean))
    },
    [isMobile, selection.activeSession, selection.terminalBindings],
  )

  const { sessionsActions, sessionsSearch, sessionsBody } = useWorkspaceSessionSection({
    sessionsMgr,
    shownSessions,
    focusedSession: selection.activeSession,
    isMobile,
    isTouch,
    history,
    projectPath,
    projectName,
    clickSession: commands.clickSession,
    openBeside: commands.openBeside,
    refreshSessions: data.sessions.refresh,
  })

  useEffect(() => {
    publishActions(sessionsActions)
    return () => publishActions(null)
  }, [sessionsActions])

  return (
    <div className="h-full min-h-0 flex flex-col">
      {sessionsSearch}
      <div className="flex-1 min-h-0 overflow-y-auto py-1" aria-live="polite">
        {sessionsBody}
      </div>
    </div>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useSessionsHeader(): PanelHeaderSlots {
  const actions = useSyncExternalStore(subscribeActions, readActions, readActions)
  return { actions }
}

// eslint-disable-next-line react-refresh/only-export-components
export const sessionsPanelDef: PanelDefinition = {
  ...PANEL_META.sessions,
  Component: SessionsPanel,
  useHeader: useSessionsHeader,
}
