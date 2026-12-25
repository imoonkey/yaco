import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { continueSession, fetchSessions, sessionStarted, startSession, closeSession as closeRemoteSession, renameSession } from '../hooks/useApi'
import { usePinnedSessions } from '../hooks/usePinnedSessions'
import { catchTyping } from '../lib/earlyTyping'
import { store } from '../lib/storage'
import { ApiError } from '../lib/apiError'
import { toastFailure } from '../lib/write'
import { collectSubtree } from './sessionLineage'
import type { AgentSession, SessionProvider, StartInput } from '../types'
import { placeSessions, type SessionWait } from './sessionGroups'
import type { AttentionBadge } from '../hooks/useAttention'

/** A row that shows before the server has started the agent (1 to 3 s). It has no terminal yet. */
export const STARTING_SESSION_PREFIX = '__starting__:'

/** For a start that never becomes a session, such as one killed in its bootstrap. */
const PENDING_START_TTL_MS = 60_000

/** A login shell or a dialog that takes longer can wait for an answer of the user. */
const INPUT_HOLD_MS = 8_000

/** So that the terminal sees that its input is returned. */
const RETURNED_MS = 1_000

/** The kill failed without a word, or the name is in use again: show the row. */
const CLOSING_SESSION_TTL_MS = 10_000

/** Before the hidden row of a kill shows again, so that no late kill goes out. */
const LIST_LIMIT_MS = 8_000

/** `id` is the start time of the session, known when the list has it. */
type Launch = { start: string; name: string; id?: string; input: StartInput }

export interface StartOptions {
  cwd?: string
  prompt?: string
  onNamed?: (session: string) => void
}

type PendingStart = { id: string; provider: SessionProvider; name: string | null; startedAt: number }

// At most one terminal for each session: a second one would be a duplicate PTY.

export type SessionClickAction =
  | { kind: 'focus'; terminalId: string }
  | { kind: 'create' }

export function resolveSessionClick(
  name: string, terminalBindings: Record<string, string>,
): SessionClickAction {
  for (const [id, session] of Object.entries(terminalBindings)) {
    if (session === name) return { kind: 'focus', terminalId: id }
  }
  return { kind: 'create' }
}

export type OpenBesideAction =
  | { kind: 'focus'; terminalId: string }
  | { kind: 'create' }

export function resolveOpenBeside(name: string, terminalBindings: Record<string, string>): OpenBesideAction {
  for (const [id, session] of Object.entries(terminalBindings)) {
    if (session === name) return { kind: 'focus', terminalId: id }
  }
  return { kind: 'create' }
}

/** Gone after 2 misses. The caller seeds restored bindings at 1. */
export function stepSessionMisses(
  prev: ReadonlyMap<string, number>, boundSessions: ReadonlySet<string>, live: ReadonlySet<string>,
): { next: Map<string, number>; dead: string[] } {
  const next = new Map<string, number>()
  const dead: string[] = []
  for (const session of boundSessions) {
    if (live.has(session)) continue
    const count = (prev.get(session) ?? 0) + 1
    if (count >= 2) dead.push(session)
    else next.set(session, count)
  }
  return { next, dead }
}

/** The name that the session of an old row has now; undefined when it has ended. A row of a start
 * in this page has no start time yet: its name is new. */
export function nameNow(row: AgentSession, sessions: readonly AgentSession[]): string | undefined {
  if (!row.createdAt) return row.name
  const names = sessions.filter(s => s.createdAt === row.createdAt).map(s => s.name)
  return names.includes(row.name) ? row.name : names[0]
}

/** The start time tells the sessions apart. A rename shows both names for a moment: the new one
 * is left out while the one of `before` is there, so that `findRenames` sees it appear when the
 * old one goes. */
export function sessionIdsByName(sessions: readonly AgentSession[], before: ReadonlyMap<string, string>): Map<string, string> {
  const ids = new Map(sessions.flatMap(({ name, createdAt }) => createdAt ? [[name, createdAt] as const] : []))
  const holders = new Map([...before].filter(([name, id]) => ids.get(name) === id).map(([name, id]) => [id, name]))
  return new Map([...ids].filter(([name, id]) => (holders.get(id) ?? name) === name))
}

/** Old name to new name. A new session that took the old name is another one: the id decides. */
export function findRenames(before: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>): Map<string, string> {
  const appeared = new Map([...now].flatMap(([name, id]) => before.get(name) === id ? [] : [[id, name] as const]))
  const renames = new Map<string, string>()
  for (const [session, id] of before) {
    if (now.get(session) === id) continue
    const name = appeared.get(id)
    if (!name) continue
    renames.set(session, name)
    appeared.delete(id)
  }
  return renames
}

const SESSION_IDS_KEY = 'yaco-session-ids-by-project'
/** The ids by name, of each project. A session can be in the lists of two projects. */
type StoredIds = Record<string, Record<string, string>>

function readStoredIds(): StoredIds {
  try {
    return JSON.parse(localStorage.getItem(SESSION_IDS_KEY) ?? '{}') as StoredIds
  } catch (e) {
    console.warn('[sessions] cannot read the session ids:', e)
    return {}
  }
}

/** The ids of the last answer that any window of this browser got. */
export function loadSessionIds(project: string): Map<string, string> {
  return new Map(Object.entries(readStoredIds()[project] ?? {}))
}

/** A name is that of one session, so a new session with it ends the entry of the old one in each
 * project. */
export function saveSessionIds(project: string, ids: ReadonlyMap<string, string>): void {
  const stored = readStoredIds()
  const current = Object.entries(stored).map(([other, names]) =>
    [other, Object.fromEntries(Object.entries(names).filter(([name, id]) => (ids.get(name) ?? id) === id))])
  const text = JSON.stringify({ ...Object.fromEntries(current), [project]: Object.fromEntries(ids) })
  if (text !== JSON.stringify(stored)) store(SESSION_IDS_KEY, text)
}

const STATUS_ORDER: AgentSession['status'][] = ['crashed', 'blocked', 'starting', 'processing', 'idle']

interface UseWorkspaceSessionsOpts {
  projectPath: string
  sessions: AgentSession[] | null
  /** False while `sessions` is the last known list. */
  current: boolean
  refreshSessions: () => Promise<void>
  projectName: string
  onSessionChange?: () => void
  onAttachSession: (name: string) => void
  onRenamed?: (oldName: string, newName: string) => void
  badgesBySession?: Record<string, AttentionBadge>
  sessionWaits?: ReadonlyMap<string, SessionWait>
  ackSession: (project: string, sessionName: string) => void
}

export function useWorkspaceSessions(opts: UseWorkspaceSessionsOpts) {
  const {
    projectPath, sessions, current,
    refreshSessions, projectName, onSessionChange,
    onAttachSession, onRenamed,
    badgesBySession, sessionWaits, ackSession,
  } = opts

  const { pinnedSessions, setPinnedSessions } = usePinnedSessions(projectName)

  const projectSessions = useMemo(() => sessions ?? [], [sessions])
  const pinnedSet = useMemo(() => new Set(pinnedSessions), [pinnedSessions])

  const [pendingStarts, setPendingStarts] = useState<PendingStart[]>([])
  const pendingSeq = useRef(0)
  /** The sessions that this page started and whose provider does not take input yet. */
  const [launches, setLaunches] = useState<readonly Launch[]>([])
  // In the render, not in an effect, and with both names: the terminal can have the new name before
  // the list, or after it, and one moment without the hold sends the held keys.
  const launching = useMemo<ReadonlyMap<string, StartInput>>(() => new Map(launches.flatMap(({ name, id, input }) =>
    [name, projectSessions.find(s => id !== undefined && s.createdAt === id)?.name ?? name].map(known => [known, input] as const))), [launches, projectSessions])
  const startNameOf = useRef((name: string) => name)
  useEffect(() => {
    startNameOf.current = (name) => {
      const id = projectSessions.find(s => s.name === name)?.createdAt
      return launches.find(launch => launch.name === name || (id !== undefined && launch.id === id))?.start ?? name
    }
    const learnIds = () => setLaunches(prev => {
      const next = prev.map(launch => launch.id !== undefined ? launch
        : { ...launch, id: projectSessions.find(s => s.name === launch.name)?.createdAt })
      return next.some(({ id }, i) => id !== prev[i].id) ? next : prev
    })
    learnIds()
  }, [projectSessions, launches])
  /** The first names of the sessions that the user ended here. */
  const endedByUser = useRef(new Set<string>())
  /** Old name to new name, until the list is read again. */
  const [renaming, setRenaming] = useState<ReadonlyMap<string, string>>(new Map())

  // Rows whose kill is in flight (about 1.4 s). A row with another provider is another one: the
  // tmux session of the user, without its agent.
  const [closingNames, setClosingNames] = useState<Map<string, Pick<AgentSession, 'provider' | 'createdAt'> & { at: number }>>(() => new Map())

  useEffect(() => {
    // The timer is for a row that never goes.
    const prune = () => setClosingNames(prev => {
      if (prev.size === 0) return prev
      const now = Date.now()
      const live = new Map(projectSessions.map(s => [s.name, s.provider]))
      const next = new Map([...prev].filter(([name, { provider, at }]) =>
        live.get(name) === provider && now - at < CLOSING_SESSION_TTL_MS))
      return next.size === prev.size ? prev : next
    })
    prune()
    if (closingNames.size === 0) return
    const timer = setTimeout(prune, CLOSING_SESSION_TTL_MS)
    return () => clearTimeout(timer)
  }, [projectSessions, closingNames])

  useEffect(() => {
    // The timer is for a list that does not change any more, because the agent crashed right after
    // the start.
    const prune = () => setPendingStarts(prev => {
      const now = Date.now()
      const next = prev.filter(p =>
        !(p.name && projectSessions.some(s => s.name === p.name)) &&
        now - p.startedAt < PENDING_START_TTL_MS,
      )
      return next.length === prev.length ? prev : next
    })
    prune()
    if (pendingStarts.length === 0) return
    const timer = setTimeout(prune, PENDING_START_TTL_MS)
    return () => clearTimeout(timer)
  }, [projectSessions, pendingStarts])

  // The state file can bring the session before the POST gives its name. No shared id exists then,
  // so a new session of the same provider retires one nameless placeholder. A wrong match only
  // drops that row sooner.
  const seenSessions = useRef<{ project: string; names: Set<string> } | null>(null)
  useEffect(() => {
    if (sessions === null) return // `[]` here would make each session a new one
    const baseline = seenSessions.current
    seenSessions.current = { project: projectName, names: new Set(sessions.map(s => s.name)) }
    if (!baseline || baseline.project !== projectName) return
    const appeared = sessions.filter(s => !baseline.names.has(s.name))
    if (appeared.length === 0) return
    const consume = () => setPendingStarts(prev => {
      if (!prev.some(p => p.name === null)) return prev
      const claims = appeared.map(s => s.provider)
      const next = prev.filter(p => {
        if (p.name !== null) return true
        const i = claims.indexOf(p.provider)
        if (i !== -1) { claims.splice(i, 1); return false }
        return true
      })
      return next.length === prev.length ? prev : next
    })
    consume()
  }, [sessions, projectName])

  const pendingRows = useMemo<AgentSession[]>(() =>
    pendingStarts
      .filter(p => !(p.name && projectSessions.some(s => s.name === p.name)))
      .map(p => ({
        name: p.name ?? p.id,
        provider: p.provider,
        status: 'starting' as const,
        project: projectName,
        summary: '',
      })),
    [pendingStarts, projectSessions, projectName],
  )

  /** The bell knows a session by its own project, which is another one for a child elsewhere. */
  const attentionKey = useCallback((name: string) =>
    `${projectSessions.find(s => s.name === name)?.project ?? projectName}::${name}`, [projectSessions, projectName])

  const getSessionBadge = useCallback((sessionName: string): AttentionBadge | null => {
    return badgesBySession?.[attentionKey(sessionName)] ?? null
  }, [badgesBySession, attentionKey])

  const getSessionWait = useCallback((sessionName: string): SessionWait | undefined => {
    return sessionWaits?.get(attentionKey(sessionName))
  }, [sessionWaits, attentionKey])

  const orderedSessions = useMemo(() => {
    const all = [...projectSessions, ...pendingRows].filter(s => { const closing = closingNames.get(s.name); return !closing || (closing.createdAt && closing.createdAt !== s.createdAt) })
    const byName = new Map(all.map(s => [s.name, s]))
    const pinned = pinnedSessions.map(n => byName.get(n)).filter((s): s is NonNullable<typeof s> => !!s)
    const unpinned = all.filter(s => !pinnedSet.has(s.name))
    const rank = (session: AgentSession) => STATUS_ORDER.indexOf(session.status)
    const ordered = [...pinned, ...unpinned.sort((a, b) => rank(a) - rank(b))]
    return placeSessions(ordered, name => pinnedSet.has(name), getSessionWait).map(row => row.session)
  }, [projectSessions, pendingRows, pinnedSessions, pinnedSet, getSessionWait, closingNames])

  /** Hold the input of a session that was just started until its provider takes it. False when the start failed, which the user sees. */
  const followStart = useCallback(async (name: string): Promise<boolean> => {
    endedByUser.current.delete(name)
    let takesInput = false
    const returnInput = () => setLaunches(prev => prev.map(launch => launch.start === name ? { ...launch, input: 'returned' } : launch))
    const limit = setTimeout(returnInput, INPUT_HOLD_MS)
    setLaunches(prev => [...prev.filter(({ start }) => start !== name), { start: name, name, input: 'held' }])
    try {
      takesInput = await sessionStarted(name)
      return true
    } catch (err) {
      console.error('Failed to start session:', err)
      if (!(err instanceof ApiError && err.status === 500)) return true // Only the connection was lost.
      if (!endedByUser.current.has(name)) toastFailure('start the session', err)
      return false
    } finally {
      clearTimeout(limit)
      if (takesInput) setLaunches(prev => prev.filter(({ start }) => start !== name))
      else {
        returnInput()
        setTimeout(() => setLaunches(prev => prev.filter(({ start, input }) => start !== name || input === 'held')), RETURNED_MS)
      }
    }
  }, [])

  const currentList = useCallback(
    async () => (current && sessions ? sessions : fetchSessions(projectName, AbortSignal.timeout(LIST_LIMIT_MS))),
    [current, sessions, projectName],
  )
  /** A row can be older than its session: the name can be that of another one now. */
  const currentName = useCallback(async (row: AgentSession): Promise<string> => {
    const name = nameNow(row, await currentList())
    if (name === undefined) throw new Error('This session has ended')
    return name
  }, [currentList])

  const startWithPlaceholder = useCallback(async (provider: SessionProvider, start: () => Promise<string>) => {
    const typing = catchTyping()
    const id = `${STARTING_SESSION_PREFIX}${provider}:${pendingSeq.current++}`
    setPendingStarts(prev => [...prev, { id, provider, name: null, startedAt: Date.now() }])
    try {
      const name = await start()
      setPendingStarts(prev => prev.map(p => (p.id === id ? { ...p, name } : p)))
      typing.giveTo(name)
      // Not a plain bind: with no terminal pane it does nothing, and a dead id gets the focus.
      const started = provider === 'shell' ? true : followStart(name)
      onAttachSession(name)
      void refreshSessions()
      if (!await started) setPendingStarts(prev => prev.filter(p => p.id !== id))
    } catch (err) {
      typing.giveBack()
      setPendingStarts(prev => prev.filter(p => p.id !== id))
      console.error('Failed to start session:', err)
      toastFailure('start the session', err)
    }
  }, [followStart, onAttachSession, refreshSessions])

  // The project root, unless the click names a worktree.
  const handleNewSession = useCallback(
    (provider: SessionProvider, { cwd = projectPath, prompt, onNamed }: StartOptions = {}) =>
      startWithPlaceholder(provider, async () => {
        const name = await startSession(provider, cwd, prompt)
        onNamed?.(name)
        return name
      }),
    [startWithPlaceholder, projectPath],
  )

  const handleContinueSession = useCallback(
    (row: AgentSession, provider: SessionProvider) => startWithPlaceholder(provider, async () => continueSession(await currentName(row), provider)),
    [startWithPlaceholder, currentName],
  )

  // Its terminals close when the session leaves the list (the reconcile of the provider).
  const killSession = useCallback(async (row: AgentSession) => {
    const { name: sessionName, provider } = row
    if (!sessionName || sessionName.startsWith(STARTING_SESSION_PREFIX)) return
    setClosingNames(prev => new Map(prev).set(sessionName, { provider, createdAt: row.createdAt, at: Date.now() }))
    const start = startNameOf.current(sessionName)
    endedByUser.current.add(start)
    try {
      await closeRemoteSession(await currentName(row), provider)
      void refreshSessions()
      onSessionChange?.()
    } catch (err) {
      endedByUser.current.delete(start)
      setClosingNames(prev => {
        if (!prev.has(sessionName)) return prev
        const next = new Map(prev)
        next.delete(sessionName)
        return next
      })
      console.error('Failed to close session:', err)
      toastFailure(`close ${sessionName}`, err)
    }
  }, [currentName, refreshSessions, onSessionChange])

  const handleRenameSession = useCallback(async (row: AgentSession, newName: string) => {
    const oldName = row.name
    if (oldName.startsWith(STARTING_SESSION_PREFIX)) return
    setRenaming(prev => new Map(prev).set(oldName, newName))
    try {
      const start = startNameOf.current(oldName)
      const name = await currentName(row)
      await renameSession(name, newName)
      setPinnedSessions(prev => prev.map(n => n === name ? newName : n))
      setLaunches(prev => prev.map(launch => launch.start === start ? { ...launch, name: newName } : launch))
      onRenamed?.(name, newName)
      onSessionChange?.()
      await refreshSessions()
    } catch (err) {
      console.error('Failed to rename session:', err)
      toastFailure(`rename ${oldName}`, err)
    } finally {
      setRenaming(prev => new Map([...prev].filter(([name]) => name !== oldName)))
    }
  }, [currentName, refreshSessions, setPinnedSessions, onSessionChange, onRenamed])

  const togglePin = useCallback((name: string) => {
    setPinnedSessions(prev =>
      prev.includes(name) ? prev.filter(n => n !== name) : [...prev, name]
    )
  }, [setPinnedSessions])

  const handlePinnedReorder = useCallback((fromName: string, toName: string) => {
    if (fromName === toName) return
    setPinnedSessions(prev => {
      const fromIdx = prev.indexOf(fromName)
      const toIdx = prev.indexOf(toName)
      if (fromIdx === -1 || toIdx === -1) return prev
      const next = [...prev]
      const [moved] = next.splice(fromIdx, 1)
      next.splice(toIdx, 0, moved)
      return next
    })
  }, [setPinnedSessions])

  const markSubtreeRead = useCallback(async (row: AgentSession) => {
    try {
      const list = await currentList()
      const parent = nameNow(row, list)
      if (parent === undefined) return
      const subtree = new Set(collectSubtree(list, parent))
      for (const { name, project } of list) if (subtree.has(name)) ackSession(project, name)
    } catch (err) {
      toastFailure('mark as read', err)
    }
  }, [currentList, ackSession])

  return useMemo(() => ({
    projectSessions,
    launching,
    renaming,
    followStart,
    pinnedSet,
    orderedSessions,
    getSessionBadge,
    getSessionWait,
    startSession: handleNewSession,
    continueSession: handleContinueSession,
    killSession,
    renameSession: handleRenameSession,
    refresh: refreshSessions,
    togglePin,
    reorderPinned: handlePinnedReorder,
    markSubtreeRead,
  }), [
    projectSessions, launching, renaming, followStart, pinnedSet, orderedSessions, getSessionBadge, getSessionWait,
    handleNewSession, handleContinueSession, killSession, handleRenameSession, refreshSessions,
    togglePin, handlePinnedReorder, markSubtreeRead,
  ])
}
