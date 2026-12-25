// Each poller runs here exactly once.
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { useGitStatus, useSessions } from '../hooks/useApi'
import { findSession, useWorkspaceSessions } from './useWorkspaceSessions'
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
  /** Old name to new name. The old one is the name of the session until the list has the new one. */
  renaming: ReadonlyMap<string, string>
  whenCurrent: WhenCurrent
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
  /** Before the first answer the sessions are the last known ones, or none. */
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

type WhenCurrent = (name: string, act: (name: string) => void | Promise<void>) => void | Promise<void>

/** How long a click on a kept row waits for the list of now. */
const HOLD_MS = 10_000

/** A kept row can be a session that ended, and its name can be that of another one now. So `act`
 * waits for the first answer and gets the name that the session of the row has then. */
function useWhenCurrent(sessions: AgentSession[] | null, current: boolean): WhenCurrent {
  const latest = useRef({ sessions, current })
  const held = useRef(new Map<ReturnType<typeof setTimeout>, { row: AgentSession; act: (name: string) => void }>())

  useEffect(() => {
    latest.current = { sessions, current }
    if (!current || !sessions) return
    const waiting = [...held.current]
    held.current.clear()
    for (const [timer, { row, act }] of waiting) {
      clearTimeout(timer)
      const session = findSession(row, sessions)
      if (session) act(session.name)
      else toast.info(`The session ${row.name} has ended`)
    }
  }, [sessions, current])

  useEffect(() => {
    const waiting = held.current
    return () => {
      for (const timer of waiting.keys()) clearTimeout(timer)
      waiting.clear()
    }
  }, [])

  return useCallback((name, act) => {
    const { sessions, current } = latest.current
    const row = current ? undefined : sessions?.find(s => s.name === name)
    if (!row) return act(name)
    const timer = setTimeout(() => {
      held.current.delete(timer)
      toast.error(`Cannot open or change ${name}: no answer from the server`)
    }, HOLD_MS)
    held.current.set(timer, { row, act: (now) => { void act(now) } })
  }, [])
}

export function useWorkspaceSessionsResource(
  opts: WorkspaceSessionsResourceOptions,
): { sessions: WorkspaceSessionsResource; loaded: boolean } {
  const { projectName, onSessionsAnswer } = opts
  const { data: rawSessions, current, refresh: refreshSessions } = useSessions(projectName, onSessionsAnswer)
  const {
    projectSessions, launching, renaming, followStart, orderedSessions, pinnedSet, getSessionBadge, getSessionWait,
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

  const whenCurrent = useWhenCurrent(rawSessions, current)

  const liveSessionHandles = useMemo(
    () => new Set((rawSessions ?? []).map(s => s.name)),
    [rawSessions],
  )

  const sessions = useMemo<WorkspaceSessionsResource>(() => ({
    projectSessions,
    launching,
    renaming,
    whenCurrent,
    followStart,
    orderedSessions,
    pinnedSet,
    liveSessionHandles,
    getSessionBadge,
    getSessionWait,
    startSession: handleNewSession,
    continueSession: async (name, provider) => whenCurrent(name, now => handleContinueSession(now, provider)),
    killSession: async ({ name, provider }) => whenCurrent(name, now => killSession({ name: now, provider })),
    renameSession: async (name, newName) => whenCurrent(name, now => handleRenameSession(now, newName)),
    togglePin,
    reorderPinned: handlePinnedReorder,
    markSubtreeRead,
    refresh,
  }), [
    projectSessions, launching, renaming, whenCurrent, followStart, orderedSessions, pinnedSet, liveSessionHandles,
    getSessionBadge, getSessionWait, handleNewSession, handleContinueSession, killSession, handleRenameSession,
    togglePin, handlePinnedReorder, markSubtreeRead, refresh,
  ])

  return useMemo(() => ({ sessions, loaded: current }), [sessions, current])
}

export function useWorkspaceData(opts: WorkspaceDataOptions): WorkspaceData {
  const git = useWorkspaceGitResource(opts.projectName, opts.worktree)
  const { sessions, loaded: sessionsLoaded } = useWorkspaceSessionsResource(opts)
  return useMemo<WorkspaceData>(() => ({ git, sessions, sessionsLoaded }), [git, sessions, sessionsLoaded])
}
