// Each poller runs here exactly once.
import { useMemo } from 'react'
import { useGitStatus, useSessions } from '../hooks/useApi'
import { useWorkspaceSessions, type StartOptions } from './useWorkspaceSessions'
import type { AgentSession, GitChange, SessionProvider, StartInput } from '../types'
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
  /** The sessions that this page started and whose provider does not take input yet. */
  launching: ReadonlyMap<string, StartInput>
  /** Old name to new name. The old one is the name of the session until the list has the new one. */
  renaming: ReadonlyMap<string, string>
  followStart: (name: string) => Promise<boolean>
  orderedSessions: AgentSession[]
  pinnedSet: Set<string>
  /** From a current answer only. */
  liveSessionHandles: Set<string>
  getSessionBadge: (name: string) => AttentionBadge | null
  getSessionWait: (name: string) => SessionWait | undefined
  /** The name, or null for a failure that the user sees. */
  startSession: (provider: SessionProvider, options?: StartOptions) => Promise<string | null>
  continueSession: (row: AgentSession, provider: SessionProvider) => Promise<string | null>
  killSession: (row: AgentSession) => Promise<void>
  renameSession: (row: AgentSession, newName: string) => Promise<void>
  togglePin: (name: string) => void
  reorderPinned: (fromName: string, toName: string) => void
  markSubtreeRead: (row: AgentSession) => Promise<void>
  refresh: () => Promise<void>
}

export interface WorkspaceData {
  git: WorkspaceGitResource
  sessions: WorkspaceSessionsResource
  /** Before the first answer the sessions are the last known ones, or none. */
  sessionsLoaded: boolean
  sessionsError: Error | null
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
): { sessions: WorkspaceSessionsResource; loaded: boolean; error: Error | null } {
  const { projectName, onSessionsAnswer } = opts
  const { data: rawSessions, current, error, refresh: refreshSessions } = useSessions(projectName, onSessionsAnswer)
  const {
    projectSessions, launching, renaming, followStart, orderedSessions, pinnedSet, getSessionBadge, getSessionWait,
    handleNewSession, handleContinueSession, killSession, handleRenameSession, togglePin,
    handlePinnedReorder, markSubtreeRead, refreshSessions: refresh,
  } = useWorkspaceSessions({
    projectPath: opts.projectPath,
    sessions: rawSessions,
    current,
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
    () => new Set((current && rawSessions || []).map(s => s.name)),
    [current, rawSessions],
  )

  const sessions = useMemo<WorkspaceSessionsResource>(() => ({
    projectSessions,
    launching,
    renaming,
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
    projectSessions, launching, renaming, followStart, orderedSessions, pinnedSet, liveSessionHandles,
    getSessionBadge, getSessionWait, handleNewSession, handleContinueSession, killSession, handleRenameSession,
    togglePin, handlePinnedReorder, markSubtreeRead, refresh,
  ])

  return useMemo(() => ({ sessions, loaded: current, error }), [sessions, current, error])
}

export function useWorkspaceData(opts: WorkspaceDataOptions): WorkspaceData {
  const git = useWorkspaceGitResource(opts.projectName, opts.worktree)
  const { sessions, loaded: sessionsLoaded, error: sessionsError } = useWorkspaceSessionsResource(opts)
  return useMemo<WorkspaceData>(() => ({ git, sessions, sessionsLoaded, sessionsError }), [git, sessions, sessionsLoaded, sessionsError])
}
