import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { continueSession, sessionStarted, startSession, closeSession as closeRemoteSession, renameSession } from '../hooks/useApi'
import { usePinnedSessions } from '../hooks/usePinnedSessions'
import { store } from '../lib/storage'
import { ApiError } from '../lib/apiError'
import { toastFailure } from '../lib/write'
import { collectSubtree } from './sessionLineage'
import type { AgentSession, SessionProvider } from '../types'
import { placeSessions, type SessionWait } from './sessionGroups'
import { PENDING_SESSION_ID } from './sessionIds'
import type { AttentionBadge } from '../hooks/useAttention'

/** Synthetic name prefix for an optimistic "starting" row shown the instant the
 *  user clicks "new session", before the server has spawned the agent (a fresh
 *  `yaco` CLI cold-starts per session, ~1-3s, longer for claude than codex).
 *  clickSession ignores these names — there is no terminal to bind to yet. */
export const STARTING_SESSION_PREFIX = '__starting__:'

/** Drop an optimistic pending start that never reconciled into a real session
 *  (e.g. the session was killed mid-bootstrap), so the placeholder can't linger. */
const PENDING_START_TTL_MS = 60_000

/** A login shell that takes longer can wait for an answer of the user. */
const INPUT_HOLD_MS = 5_000

/** Safety bound on an optimistic kill-hide: if a killed row hasn't left the server
 *  list within this window the kill silently failed or the name was reused, so stop
 *  hiding it — a phantom must never linger. */
const CLOSING_SESSION_TTL_MS = 10_000

type PendingStart = { id: string; provider: SessionProvider; name: string | null; startedAt: number }

// --- Pure session routing (design: VSCode Tab Groups — flat resolver) --------
//
// These decide WHICH terminal tab a session gesture targets, given the live
// bindings. The provider wires the decision onto setActiveGroupTab (focus) /
// openBoundTerminalTab (create+bind) / splitGroup (open beside). Pure, so the
// state machines are unit-tested without mounting the provider.

export type SessionClickAction =
  | { kind: 'focus'; terminalId: string } // already shown → focus its tab (no rebind / no dup PTY)
  | { kind: 'create' } // not shown → create a terminal tab bound to the session on create

/** Flat session resolver: focus the terminal tab already showing `name`, else
 *  signal that a new bound terminal tab must be created in the target group. A
 *  session click never rebinds an existing terminal — create+bind is atomic. */
export function resolveSessionClick(
  name: string, terminalBindings: Record<string, string>,
): SessionClickAction {
  for (const [id, session] of Object.entries(terminalBindings)) {
    if (session === name) return { kind: 'focus', terminalId: id }
  }
  return { kind: 'create' }
}

export type OpenBesideAction =
  | { kind: 'focus'; terminalId: string } // 1-per-session: already shown → focus it
  | { kind: 'create' } // else open a new terminal bound to the session

/** Open-beside with the 1-per-session guard: focus the terminal already showing
 *  `name`, else signal that a new bound terminal must be created. */
export function resolveOpenBeside(name: string, terminalBindings: Record<string, string>): OpenBesideAction {
  for (const [id, session] of Object.entries(terminalBindings)) {
    if (session === name) return { kind: 'focus', terminalId: id }
  }
  return { kind: 'create' }
}

/** Step the per-session miss-count map one poll. A bound session present in
 *  `live` resets (omitted from the result); an absent one increments. A session
 *  reaching 2 misses is returned as `dead` (its terminal pane(s) should close).
 *  Restored bindings are pre-seeded at 1 by the caller, so a session that died
 *  between reloads reaches 2 on the first poll confirming it absent (§3.9). */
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

/** The provider id of each session by its name. A rename shows both names for a moment: the
 *  new one is left out while the one of `before` is there, so that `findRenames` sees it
 *  appear when the old one goes. */
export function sessionIdsByName(sessions: readonly AgentSession[], before: ReadonlyMap<string, string>): Map<string, string> {
  const ids = new Map(sessions.flatMap(({ name, sessionId }) =>
    sessionId && sessionId !== PENDING_SESSION_ID ? [[name, sessionId] as const] : []))
  const holders = new Map([...before].filter(([name, id]) => ids.get(name) === id).map(([name, id]) => [id, name]))
  return new Map([...ids].filter(([name, id]) => (holders.get(id) ?? name) === name))
}

/** The sessions that have another name in the newest answer (old name → new name). A new
 *  session that took the old name is another one: the id decides. */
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

const SESSION_IDS_KEY = 'yaco-session-ids'
type StoredIds = Record<string, { project: string; id: string }>

function readStoredIds(): StoredIds {
  try {
    return JSON.parse(localStorage.getItem(SESSION_IDS_KEY) ?? '{}') as StoredIds
  } catch (e) {
    console.warn('[sessions] cannot read the session ids:', e)
    return {}
  }
}

/** The ids of the last answer that any window of this browser got. A name is that of one
 *  session, so a session of another project with the same name takes its place. */
export function loadSessionIds(project: string): Map<string, string> {
  return new Map(Object.entries(readStoredIds()).flatMap(([name, stored]) => (stored.project === project ? [[name, stored.id] as const] : [])))
}

export function saveSessionIds(project: string, ids: ReadonlyMap<string, string>): void {
  const stored = readStoredIds()
  const others = Object.entries(stored).filter(([, session]) => session.project !== project)
  const text = JSON.stringify(Object.fromEntries([...others, ...[...ids].map(([name, id]) => [name, { project, id }] as const)]))
  if (text !== JSON.stringify(stored)) store(SESSION_IDS_KEY, text)
}

/** In a group, and below a parent. */
const STATUS_ORDER: AgentSession['status'][] = ['crashed', 'blocked', 'starting', 'processing', 'idle']

// --- Hook -------------------------------------------------------------------

interface UseWorkspaceSessionsOpts {
  projectPath: string
  sessions: AgentSession[] | null
  refreshSessions: () => Promise<void>
  projectName: string
  onSessionChange?: () => void
  /** Show a session in a terminal — the create-or-focus-or-bind path (clickSession).
   *  A new session routes through this so it always lands in a (possibly new) live
   *  terminal pane, never a no-op bind against zero panes. */
  onAttachSession: (name: string) => void
  /** Move what the page holds under `oldName` (terminal bindings, chat draft) to `newName`. */
  onRenamed?: (oldName: string, newName: string) => void
  // Attention rollup badge per session subtree (`proj::name`) + owned-idle "your
  // turn" set, both from the server-projected snapshot. Separate from status.
  badgesBySession?: Record<string, AttentionBadge>
  sessionWaits?: ReadonlyMap<string, SessionWait>
  // Ack one session's REVIEW watermark (from useAttention). Used to fan a
  // "mark subtree read" across a parent and all its descendants.
  ackSession: (project: string, sessionName: string) => void
}

export function useWorkspaceSessions(opts: UseWorkspaceSessionsOpts) {
  const {
    projectPath, sessions,
    refreshSessions, projectName, onSessionChange,
    onAttachSession, onRenamed,
    badgesBySession, sessionWaits, ackSession,
  } = opts

  const { pinnedSessions, setPinnedSessions } = usePinnedSessions(projectName)

  const projectSessions = useMemo(() => sessions ?? [], [sessions])
  const pinnedSet = useMemo(() => new Set(pinnedSessions), [pinnedSessions])

  // Optimistic "starting" rows: shown the instant the user clicks new-session so
  // the list doesn't sit empty for the seconds the CLI takes to spawn the agent.
  // A pending start carries the real handle once POST resolves; it's dropped once
  // that handle shows up in the server list (reconciled) or after a TTL (safety).
  const [pendingStarts, setPendingStarts] = useState<PendingStart[]>([])
  const pendingSeq = useRef(0)
  /** The sessions that this page started and whose provider does not run yet. */
  const [launching, setLaunching] = useState<ReadonlySet<string>>(new Set())

  // Sessions hidden optimistically while their kill is in flight (name → provider and click time),
  // so the row vanishes on click instead of waiting out the slow cold `yaco agent
  // kill` spawn (~1.4s). A name leaves this set when the kill drops it from the
  // server list (normal case, pruned below), the kill throws (restored in
  // killSession's catch), or it ages out — so a reused name can never stay masked. A row
  // with another provider is another one: the tmux session of the user, without its agent.
  // Visibility is driven by projectSessions; this set only ever subtracts, so
  // clearing it is synchronized with the committed list (no reappear flash).
  const [closingNames, setClosingNames] = useState<Map<string, { provider: string; at: number }>>(() => new Map())

  useEffect(() => {
    // Drop a name once its row has left the server list (kill landed) or aged out.
    // The updater returns `prev` unchanged when nothing pruned, so it can't cascade
    // renders; the timer expires a hide whose row never disappears (silent failure).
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
    // Reconcile against the latest server list: drop a pending start once its real
    // handle has landed (or it aged out). The updater returns `prev` unchanged when
    // nothing was pruned, so this can't cascade renders. An explicit timer ensures a
    // placeholder whose session never materializes still expires even if the server
    // list goes quiet (e.g. the agent crashed right after POST resolved).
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

  // A placeholder's real session can surface in the server list (the sessions-dir
  // watcher fires when `yaco agent start` writes the state file) BEFORE its start
  // POST resolves with the handle — so it can't be matched by name yet, and the
  // synthetic "Starting…" row would briefly double the real one. Bridge with
  // identity-free correlation: when a session newly appears for a provider that has
  // a still-nameless pending start, retire that placeholder (one per appearance).
  //
  // Provider-coarse on purpose — no shared id exists pre-POST. An unrelated
  // same-provider session appearing could retire a placeholder a beat early, but
  // that only drops the optimistic row sooner; the real start still lands as a
  // normal row, so the terminal state is always correct. Baseline only off a real
  // (non-null) snapshot and reset it across project switches, so a first load or
  // project change never reads every existing session as "new".
  const seenSessions = useRef<{ project: string; names: Set<string> } | null>(null)
  useEffect(() => {
    if (sessions === null) return // no server snapshot yet — don't baseline on the [] fallback
    const baseline = seenSessions.current
    seenSessions.current = { project: projectName, names: new Set(sessions.map(s => s.name)) }
    if (!baseline || baseline.project !== projectName) return // fresh baseline → nothing has "appeared"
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

  // Rows for pending starts not yet present in the server list (real handle once
  // known, else the synthetic prefixed id). Status 'starting' buckets them with
  // other in-flight sessions in the ordering below.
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

  // Rollup badge for a session subtree (count + worst-tier color). Separate from
  // the self-only status dot — never used to recolor it.
  const getSessionBadge = useCallback((sessionName: string): AttentionBadge | null => {
    return badgesBySession?.[`${projectName}::${sessionName}`] ?? null
  }, [badgesBySession, projectName])

  /** The live row of the bell for this session. */
  const getSessionWait = useCallback((sessionName: string): SessionWait | undefined => {
    return sessionWaits?.get(`${projectName}::${sessionName}`)
  }, [sessionWaits, projectName])

  // The order of the list, also for the keys that go through the sessions.
  const orderedSessions = useMemo(() => {
    const all = [...projectSessions, ...pendingRows].filter(s => !closingNames.has(s.name))
    const byName = new Map(all.map(s => [s.name, s]))
    const pinned = pinnedSessions.map(n => byName.get(n)).filter((s): s is NonNullable<typeof s> => !!s)
    const unpinned = all.filter(s => !pinnedSet.has(s.name))
    const rank = (session: AgentSession) => STATUS_ORDER.indexOf(session.status)
    const ordered = [...pinned, ...unpinned.sort((a, b) => rank(a) - rank(b))]
    return placeSessions(ordered, name => pinnedSet.has(name), getSessionWait).map(row => row.session)
  }, [projectSessions, pendingRows, pinnedSessions, pinnedSet, getSessionWait, closingNames])

  /** Hold the input of a session that was just started until its provider runs. False when the start failed, which the user sees. */
  const followStart = useCallback(async (name: string): Promise<boolean> => {
    const release = () => setLaunching(prev => new Set([...prev].filter(other => other !== name)))
    const limit = setTimeout(release, INPUT_HOLD_MS)
    setLaunching(prev => new Set(prev).add(name))
    try {
      await sessionStarted(name)
      return true
    } catch (err) {
      console.error('Failed to start session:', err)
      if (!(err instanceof ApiError && err.status === 500)) return true // Only the connection was lost.
      toastFailure('start the session', err)
      return false
    } finally {
      clearTimeout(limit)
      release()
    }
  }, [])

  const startWithPlaceholder = useCallback(async (provider: SessionProvider, start: () => Promise<string>) => {
    const id = `${STARTING_SESSION_PREFIX}${provider}:${pendingSeq.current++}`
    setPendingStarts(prev => [...prev, { id, provider, name: null, startedAt: Date.now() }])
    try {
      const name = await start()
      setPendingStarts(prev => prev.map(p => (p.id === id ? { ...p, name } : p)))
      // Show the new session through the create-or-focus-or-bind path so it always
      // lands in a live terminal pane (creating one if none exist), never a no-op
      // bind that would then focus a dead terminal id.
      const started = followStart(name)
      onAttachSession(name)
      void refreshSessions()
      if (!await started) setPendingStarts(prev => prev.filter(p => p.id !== id))
    } catch (err) {
      setPendingStarts(prev => prev.filter(p => p.id !== id))
      console.error('Failed to start session:', err)
      toastFailure('start the session', err)
    }
  }, [followStart, onAttachSession, refreshSessions])

  // cwd = base project root (design §2/§6): a new interactive session spawns
  // at the project root, never the selected worktree — worktree-bound runs go
  // through the task/orchestration layer with an explicit cwd.
  const handleNewSession = useCallback(
    (provider: SessionProvider) => startWithPlaceholder(provider, () => startSession(provider, projectPath)),
    [startWithPlaceholder, projectPath],
  )

  const handleContinueSession = useCallback(
    (name: string, provider: SessionProvider) => startWithPlaceholder(provider, () => continueSession(name, provider)),
    [startWithPlaceholder],
  )

  // Killing a session ends it remotely; its terminal pane(s) close via the
  // provider's reconcile when the session leaves the live set (design: §3.7) — no
  // separate detach here.
  const killSession = useCallback(async ({ name: sessionName, provider }: Pick<AgentSession, 'name' | 'provider'>) => {
    if (!sessionName || sessionName.startsWith(STARTING_SESSION_PREFIX)) return
    // Hide the row immediately; the kill round-trip is a slow cold CLI spawn. The
    // prune effect drops it once the kill removes it from the server list.
    setClosingNames(prev => new Map(prev).set(sessionName, { provider, at: Date.now() }))
    try {
      await closeRemoteSession(sessionName, provider)
      void refreshSessions()
      onSessionChange?.()
    } catch (err) {
      // Kill failed — the session is still live, so un-hide it at once rather than
      // wait out the TTL, letting the row reappear.
      setClosingNames(prev => {
        if (!prev.has(sessionName)) return prev
        const next = new Map(prev)
        next.delete(sessionName)
        return next
      })
      console.error('Failed to close session:', err)
      toastFailure(`close ${sessionName}`, err)
    }
  }, [refreshSessions, onSessionChange])

  const handleRenameSession = useCallback(async (oldName: string, newName: string) => {
    if (oldName.startsWith(STARTING_SESSION_PREFIX)) return // placeholder has no server-side session yet
    try {
      await renameSession(oldName, newName)
      setPinnedSessions(prev => prev.map(n => n === oldName ? newName : n))
      onRenamed?.(oldName, newName)
      void refreshSessions()
      onSessionChange?.()
    } catch (err) {
      console.error('Failed to rename session:', err)
      toastFailure(`rename ${oldName}`, err)
    }
  }, [refreshSessions, setPinnedSessions, onSessionChange, onRenamed])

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

  // Mark a parent session and all its descendants read: ack each subtree member's
  // REVIEW watermark. This clears their Ready / done items ("your turn", task-done)
  // exactly like project/bell mark-all-read; it never touches Needs-you (blocked /
  // crashed have no read concept). The subtree is derived from the project session
  // list's `parentSession` links (cycle-guarded in collectSubtree).
  const markSubtreeRead = useCallback((parentName: string) => {
    for (const name of collectSubtree(projectSessions, parentName)) {
      ackSession(projectName, name)
    }
  }, [projectSessions, ackSession, projectName])

  return {
    projectSessions,
    launching,
    followStart,
    pinnedSet,
    orderedSessions,
    getSessionBadge,
    getSessionWait,
    handleNewSession,
    handleContinueSession,
    killSession,
    handleRenameSession,
    refreshSessions,
    togglePin,
    handlePinnedReorder,
    markSubtreeRead,
  }
}
