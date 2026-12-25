// Each poller runs here exactly once.
import { useMemo } from 'react'
import { useGitStatus, useSessions } from '../hooks/useApi'
import { useWorkspaceSessions } from './useWorkspaceSessions'
import type { AgentSession, GitChange, SessionProvider } from '../types'
import type { SessionWait } from './sessionGroups'
import type { AttentionBadge } from '../hooks/useAttention'

export interface WorkspaceGitResource {
  changes: GitChange[]
  stale: boolean
  noRepo?: boolean
  stats?: { added: number; deleted: number }
  loading: boolean
  error: Error | null
  refresh: () => Promise<void>
}

export interface WorkspaceSessionsResource {
  projectSessions: AgentSession[]
  /** The sessions that this page started and whose provider does not run yet. */
  launching: ReadonlySet<string>
  followStart: (name: string) => Promise<boolean>
  orderedSessions: AgentSession[]
  pinnedSet: Set<string>
  liveSessionHandles: Set<string>
  getSessionBadge: (name: string) => AttentionBadge | null
  getSessionWait: (name: string) => SessionWait | undefined
  startSession: (provider: SessionProvider) => Promise<void>
  continueSession: (name: string, provider: SessionProvider) => Promise<void>
  killSession: (session: Pick<AgentSession, 'name' | 'provider'>) => Promise<void>
  renameSession: (oldName: string, newName: string) => Promise<void>
  togglePin: (name: string) => void
  reorderPinned: (fromName: string, toName: string) => void
  markSubtreeRead: (parentName: string) => void
  refresh: () => Promise<void>
}

export interface WorkspaceData {
  git: WorkspaceGitResource
  sessions: WorkspaceSessionsResource
  /** Else a poller without an answer looks like "no sessions" to an attach intent. */
  sessionsLoaded: boolean
}

export interface WorkspaceSessionsResourceOptions {
  projectName: string
  /** Gets each answer of the sessions poller, also an equal one. */
  onSessionsAnswer?: (sessions: AgentSession[]) => void
  /** The folder of a new session: the project root, NOT the selected worktree. */
  projectPath: string
  onSessionChange?: () => void
  onAttachSession: (name: string) => void
  onRenamed?: (oldName: string, newName: string) => void
  badgesBySession?: Record<string, AttentionBadge>
  sessionWaits?: ReadonlyMap<string, SessionWait>
  ackSession: (project: string, sessionName: string) => void
}

export interface WorkspaceDataOptions extends WorkspaceSessionsResourceOptions {
  worktree?: string | null
}

export function useWorkspaceGitResource(
  projectName: string | null,
  worktree?: string | null,
): WorkspaceGitResource {
  const { data, error, loading, refresh } = useGitStatus(projectName, worktree)
  return useMemo<WorkspaceGitResource>(() => ({
    changes: data?.changes ?? [],
    stale: data?.stale ?? false,
    noRepo: data?.noRepo,
    stats: data?.stats,
    loading,
    error,
    refresh,
  }), [data, loading, error, refresh])
}

export function useWorkspaceSessionsResource(
  opts: WorkspaceSessionsResourceOptions,
): { sessions: WorkspaceSessionsResource; loaded: boolean } {
  const { projectName, onSessionsAnswer } = opts
  const { data: rawSessions, refresh: refreshSessions } = useSessions(projectName, onSessionsAnswer)
  const {
    projectSessions, launching, followStart, orderedSessions, pinnedSet, getSessionBadge, getSessionWait,
    handleNewSession, handleContinueSession, killSession, handleRenameSession, togglePin,
    handlePinnedReorder, markSubtreeRead, refreshSessions: refresh,
  } = useWorkspaceSessions({
    projectPath: opts.projectPath,
    sessions: rawSessions,
    refreshSessions,
    projectName,
    onSessionChange: opts.onSessionChange,
    onAttachSession: opts.onAttachSession,
    onRenamed: opts.onRenamed,
    badgesBySession: opts.badgesBySession,
    sessionWaits: opts.sessionWaits,
    ackSession: opts.ackSession,
  })

  const liveSessionHandles = useMemo(
    () => new Set((rawSessions ?? []).map(s => s.name)),
    [rawSessions],
  )

  const sessions = useMemo<WorkspaceSessionsResource>(() => ({
    projectSessions,
    launching,
    followStart,
    orderedSessions,
    pinnedSet,
    liveSessionHandles,
    getSessionBadge,
    getSessionWait,
    startSession: handleNewSession,
    continueSession: handleContinueSession,
    killSession,
    renameSession: handleRenameSession,
    togglePin,
    reorderPinned: handlePinnedReorder,
    markSubtreeRead,
    refresh,
  }), [
    projectSessions, launching, followStart, orderedSessions, pinnedSet, liveSessionHandles,
    getSessionBadge, getSessionWait, handleNewSession, handleContinueSession, killSession, handleRenameSession,
    togglePin, handlePinnedReorder, markSubtreeRead, refresh,
  ])

  return useMemo(() => ({ sessions, loaded: rawSessions != null }), [sessions, rawSessions])
}

export function useWorkspaceData(opts: WorkspaceDataOptions): WorkspaceData {
  const git = useWorkspaceGitResource(opts.projectName, opts.worktree)
  const { sessions, loaded: sessionsLoaded } = useWorkspaceSessionsResource(opts)
  return useMemo<WorkspaceData>(() => ({ git, sessions, sessionsLoaded }), [git, sessions, sessionsLoaded])
}
