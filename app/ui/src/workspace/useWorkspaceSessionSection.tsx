import { useState, useCallback, useRef, useEffect, useMemo, useReducer, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { ChevronRight, History, Radio, Search } from 'lucide-react'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { ProviderIcon } from '../components/SessionIcons'
import { store } from '../lib/storage'
import { getProviderUi, startableProviders } from '../lib/providerUi'
import { SessionItem, waitLabel } from './WorkspaceSessionList'
import { SessionSearchBox } from './SessionSearchBox'
import { collectSubtree, filterCollapsedRows } from './sessionLineage'
import { placeSessions, SESSION_GROUPS, type PlacedRow, type SessionWait } from './sessionGroups'
import { useHeldRows } from './useHeldRows'
import { findRenames, sessionIdsByName } from './useWorkspaceSessions'
import { matchAgentSessions, matchHistorySessions } from './sessionSearch'
import { WorkspaceHistoryList } from './WorkspaceHistoryList'
import { SectionRefreshButton } from './SectionHeader'
import { ListSkeleton } from './ListSkeleton'
import type { AgentSession, HistorySession } from '../types'
import type { AttentionBadge } from '../hooks/useAttention'

interface SessionsMgr {
  /** False until the first answer of the server. */
  loaded: boolean
  orderedSessions: AgentSession[]
  projectSessions: AgentSession[]
  pinnedSet: Set<string>
  getSessionBadge: (name: string) => AttentionBadge | null
  getSessionWait: (name: string) => SessionWait | undefined
  killSession: (session: Pick<AgentSession, 'name' | 'provider'>) => Promise<void>
  handleNewSession: (provider: string) => Promise<void>
  followStart: (name: string) => Promise<boolean>
  handleContinueSession: (name: string, provider: string) => Promise<void>
  handleRenameSession: (old: string, next: string) => Promise<void>
  togglePin: (name: string) => void
  handlePinnedReorder: (from: string, to: string) => void
  markSubtreeRead: (parentName: string) => void
  detachActiveSession: () => boolean
}

interface UseWorkspaceSessionSectionOpts {
  sessionsMgr: SessionsMgr
  /** Session names currently bound to a terminal tab → these rows read as live. */
  shownSessions: Set<string>
  /** Session bound to the FOCUSED terminal → that row gets the focused tier. */
  focusedSession: string
  isMobile: boolean
  isTouch: boolean
  history: { data: HistorySession[] | null; loading: boolean; refresh: () => Promise<void> }
  projectPath: string
  projectName: string
  /** Primary gesture: focus the shown terminal tab, else create a bound tab in the target group. */
  clickSession: (name: string) => void
  /** "Open beside": focus if already shown, else split an empty group + a new bound tab (1-per-session). */
  openBeside: (name: string) => void
  refreshSessions: () => Promise<void>
}

/** What is folded in the list of a project: parent sessions by name, and the group "Quiet". */
function loadFolds(project: string): { collapsedSessions: Set<string>; quietFolded: boolean } {
  try {
    const parsed = JSON.parse(localStorage.getItem(`yaco-sessions:${project}`) ?? '{}')
    return {
      collapsedSessions: new Set<string>(Array.isArray(parsed.collapsedSessions) ? parsed.collapsedSessions : []),
      quietFolded: parsed.quietFolded === true,
    }
  } catch {
    return { collapsedSessions: new Set(), quietFolded: false }
  }
}

export function useWorkspaceSessionSection(opts: UseWorkspaceSessionSectionOpts): {
  sessionsActions: ReactNode
  sessionsSearch: ReactNode
  sessionsBody: ReactNode
} {
  const {
    sessionsMgr, shownSessions, focusedSession, isMobile, isTouch, history,
    clickSession, openBeside, refreshSessions,
  } = opts

  const [sessionTab, setSessionTab] = useState<'live' | 'history'>('live')
  const [resumingId, setResumingId] = useState<string | null>(null)
  /** The session of the open confirmation. A touch hits the small button by accident, and
   *  one that yaco did not start can have windows that nothing here shows. */
  const [killing, setKilling] = useState<AgentSession | null>(null)
  const [draggedSession, setDraggedSession] = useState<string | null>(null)
  const [cmdCtrlHeld, setCmdCtrlHeld] = useState(false)
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false)
  const [sessionSearchQuery, setSessionSearchQuery] = useState('')
  const sessionSearchRef = useRef<HTMLInputElement>(null)
  const [collapsedSessions, setCollapsedSessions] = useState(() => loadFolds(opts.projectName).collapsedSessions)
  const [quietFolded, setQuietFolded] = useState(() => loadFolds(opts.projectName).quietFolded)
  // The ages in the rows go on while nothing else changes.
  const [, tick] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const timer = setInterval(tick, 60_000)
    return () => clearInterval(timer)
  }, [])

  // The folds are kept by name, so a rename takes its fold along.
  const [seen, setSeen] = useState({ sessions: sessionsMgr.orderedSessions, ids: sessionIdsByName(sessionsMgr.orderedSessions, new Map()) })
  if (seen.sessions !== sessionsMgr.orderedSessions) {
    const ids = sessionIdsByName(sessionsMgr.orderedSessions, seen.ids)
    const renames = findRenames(seen.ids, ids)
    setSeen({ sessions: sessionsMgr.orderedSessions, ids })
    if ([...renames.keys()].some(name => collapsedSessions.has(name))) {
      setCollapsedSessions(new Set([...collapsedSessions].map(name => renames.get(name) ?? name)))
    }
  }

  const toggleCollapse = useCallback((name: string) => {
    setCollapsedSessions(prev => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }, [])

  // Persist collapse state per project, pruning names of sessions that are gone.
  // The empty-list guard avoids clobbering state during a transient empty refresh.
  useEffect(() => {
    const present = new Set(sessionsMgr.orderedSessions.map(s => s.name))
    if (present.size === 0) return
    const live = [...collapsedSessions].filter(name => present.has(name))
    store(`yaco-sessions:${opts.projectName}`, JSON.stringify({ collapsedSessions: live, quietFolded }))
  }, [opts.projectName, collapsedSessions, quietFolded, sessionsMgr.orderedSessions])

  useEffect(() => {
    const update = (e: KeyboardEvent) => setCmdCtrlHeld(e.metaKey && e.ctrlKey)
    const clear = () => setCmdCtrlHeld(false)
    window.addEventListener('keydown', update)
    window.addEventListener('keyup', update)
    window.addEventListener('blur', clear)
    document.addEventListener('visibilitychange', clear)
    return () => {
      window.removeEventListener('keydown', update)
      window.removeEventListener('keyup', update)
      window.removeEventListener('blur', clear)
      document.removeEventListener('visibilitychange', clear)
    }
  }, [])

  // Auto-fetch history when History tab first opens
  const historyFetchedRef = useRef(false)
  useEffect(() => {
    if (sessionTab === 'history' && !historyFetchedRef.current) {
      historyFetchedRef.current = true
      void history.refresh()
    }
  }, [sessionTab, history])

  // Primary click → clickSession owns focus-or-create + the mobile reveal, so the
  // panel never sets active session or switches groups itself.
  const handleRefresh = useCallback(() => {
    if (sessionTab === 'history') {
      return history.refresh()
    }
    return refreshSessions()
  }, [history, refreshSessions, sessionTab])

  const handleToggleSessionSearch = useCallback(() => {
    if (sessionSearchOpen) {
      setSessionSearchQuery('')
      setSessionSearchOpen(false)
      return
    }
    flushSync(() => setSessionSearchOpen(true))
    sessionSearchRef.current?.focus()
  }, [sessionSearchOpen])

  // --- Actions bar ---
  const sessionsActions: ReactNode = (
    <div className="flex items-center gap-1">
      {sessionTab === 'live' && (
        <div className="flex gap-1">
          {startableProviders.map(p => (
            <button key={p} type="button" onClick={() => { void sessionsMgr.handleNewSession(p) }} className="section-header-icon-btn" title={`New ${getProviderUi(p).label}`} aria-label={`New ${getProviderUi(p).label}`}>
              <ProviderIcon provider={p} className="" />
            </button>
          ))}
        </div>
      )}
      <span className="mx-0.5 inline-block w-px h-3.5" style={{ backgroundColor: 'var(--sol-text-dim)', opacity: 0.4 }} />
      <button
        type="button"
        onClick={handleToggleSessionSearch}
        className="section-header-icon-btn"
        title={sessionSearchOpen ? 'Hide session search' : 'Search sessions'}
        aria-label={sessionSearchOpen ? 'Hide session search' : 'Search sessions'}
        aria-pressed={sessionSearchOpen}
      >
        <Search />
      </button>
      <div
        className="session-tab-toggle flex rounded overflow-hidden cursor-pointer"
        onClick={() => setSessionTab(sessionTab === 'live' ? 'history' : 'live')}
        title={sessionTab === 'live' ? 'Show history' : 'Show live sessions'}
      >
        <span className="session-tab-seg" data-active={sessionTab === 'live'}>
          <Radio size={14} />
        </span>
        <span className="session-tab-seg" data-active={sessionTab === 'history'}>
          <History size={14} />
        </span>
      </div>
      <SectionRefreshButton onClick={handleRefresh} title={sessionTab === 'history' ? 'Refresh history' : 'Refresh live sessions'} />
    </div>
  )

  // --- Body ---
  const effectiveSessionSearchQuery = sessionSearchOpen ? sessionSearchQuery : ''
  const searchActive = effectiveSessionSearchQuery.trim().length > 0
  const liveSearchResults = useMemo(
    () => matchAgentSessions(sessionsMgr.orderedSessions, effectiveSessionSearchQuery),
    [sessionsMgr.orderedSessions, effectiveSessionSearchQuery],
  )
  const filteredLiveSessions = useMemo(
    () => liveSearchResults.map(result => result.item),
    [liveSearchResults],
  )
  const liveSearchMatches = useMemo(
    () => new Map(liveSearchResults.map(result => [result.item.name, result.match])),
    [liveSearchResults],
  )
  const historySearchResults = useMemo(
    () => history.data ? matchHistorySessions(history.data, effectiveSessionSearchQuery) : null,
    [history.data, effectiveSessionSearchQuery],
  )
  const filteredHistory = useMemo(
    () => historySearchResults?.map(result => result.item) ?? null,
    [historySearchResults],
  )
  const historySearchMatches = useMemo(
    () => new Map((historySearchResults ?? []).map(result => [result.item.id, result.match])),
    [historySearchResults],
  )

  const searchBox = (
    <SessionSearchBox
      key="session-search"
      ref={sessionSearchRef}
      value={sessionSearchQuery}
      placeholder={sessionTab === 'live' ? 'Search live sessions...' : 'Search session history...'}
      resultCount={sessionTab === 'live' ? filteredLiveSessions.length : filteredHistory?.length ?? 0}
      totalCount={sessionTab === 'live' ? sessionsMgr.orderedSessions.length : history.data?.length ?? 0}
      className="session-search-row shrink-0 px-1 pt-1.5 pb-1"
      onChange={setSessionSearchQuery}
      onClear={() => setSessionSearchQuery('')}
    />
  )
  const liveEmptyMessage = sessionsMgr.projectSessions.length === 0 || !searchActive
    ? 'No live sessions'
    : 'No matching live sessions'
  const historyEmptyMessage = searchActive && (history.data?.length ?? 0) > 0
    ? 'No matching past sessions'
    : 'No past sessions'

  const sessionsByName = new Map(filteredLiveSessions.map(session => [session.name, session]))

  /** An agent can ask and go on with its work: only the bell knows of that question. */
  const besideWork = (session: AgentSession): string | null =>
    session.status === 'processing' && sessionsMgr.getSessionWait(session.name)?.kind === 'needs-you' ? 'Has a question' : null

  /** The session below a folded parent that asks, and what: one in the bell first, then the
   *  oldest. One that the bell leaves to the parent counts too, because it is hidden here. */
  const hiddenAskOf = (parent: AgentSession): string | null => {
    const [asking] = collectSubtree(filteredLiveSessions, parent.name).slice(1)
      .flatMap((name) => {
        const session = sessionsByName.get(name)
        const label = session && (waitLabel(session) ?? besideWork(session))
        if (!label) return []
        const wait = sessionsMgr.getSessionWait(name)
        return [{ text: `${name}: ${label}`, inBell: wait ? 0 : 1, since: wait?.since ?? Date.parse(session.statusEnteredAt ?? '') }]
      })
      .sort((a, b) => a.inBell - b.inBell || a.since - b.since)
    return asking?.text ?? null
  }
  /** What a row asks besides its own state. */
  const askOf = ({ session, hasChildren }: PlacedRow): string | null =>
    besideWork(session) ?? (hasChildren && collapsedSessions.has(session.name) ? hiddenAskOf(session) : null)

  // Lineage is built over the visible list (after search), so a parent is always followed
  // by its visible descendants, in the group of its subtree.
  const placedRows = placeSessions(filteredLiveSessions, name => sessionsMgr.pinnedSet.has(name), sessionsMgr.getSessionWait)
    .map((row): PlacedRow => row.lines === 1 && askOf(row) ? { ...row, lines: 2 } : row)
  const { rows: placed, holdProps, settle } = useHeldRows(placedRows, effectiveSessionSearchQuery)

  const renderSessionItem = (row: PlacedRow) => {
    const { session: s, depth, hasChildren, lines, gone } = row
    if (gone) return <div key={`session:${s.name}`} aria-hidden className="session-row" data-lines={lines} />
    const isPinned = sessionsMgr.pinnedSet.has(s.name)
    const idx = sessionsMgr.orderedSessions.findIndex(x => x.name === s.name)
    const shortcutIndex = cmdCtrlHeld && idx >= 0 && idx < 9 ? idx + 1 : null
    const isCollapsed = collapsedSessions.has(s.name)
    return (
      <SessionItem key={`session:${s.name}`} session={s} isActive={shownSessions.has(s.name)} focused={!!focusedSession && s.name === focusedSession} pinned={isPinned} depth={depth}
        hasChildren={hasChildren}
        collapsed={isCollapsed}
        onToggleCollapse={() => toggleCollapse(s.name)}
        // Rollup badge only on a COLLAPSED parent (subtree attention, hidden
        // children); separate from the self-only status dot.
        rollupBadge={hasChildren && isCollapsed ? sessionsMgr.getSessionBadge(s.name) : null}
        ask={askOf(row)}
        yourTurn={sessionsMgr.getSessionWait(s.name)?.kind === 'ready'}
        waitSince={sessionsMgr.getSessionWait(s.name)?.since}
        lines={lines}
        shortcutIndex={shortcutIndex}
        searchMatch={liveSearchMatches.get(s.name)}
        onKill={() => { if (isTouch || s.unmanaged) setKilling(s); else void sessionsMgr.killSession(s) }}
        onClick={() => clickSession(s.name)}
        onOpenBeside={isMobile ? undefined : () => openBeside(s.name)}
        onPin={() => { settle(); sessionsMgr.togglePin(s.name) }}
        onRename={s.provider !== 'shell' ? (newName) => { void sessionsMgr.handleRenameSession(s.name, newName) } : undefined}
        onContinue={s.provider !== 'shell' ? (provider) => { void sessionsMgr.handleContinueSession(s.name, provider) } : undefined}
        // Parent-only: mark this session + its whole subtree read (acks each member's
        // REVIEW). Leaves get no handler so the MenuItem never renders for them.
        onMarkSubtreeRead={hasChildren ? () => sessionsMgr.markSubtreeRead(s.name) : undefined}
        {...(isPinned ? {
          onDragStart: (e: React.DragEvent) => { e.dataTransfer.setData('text/plain', s.name); e.dataTransfer.effectAllowed = 'move'; setDraggedSession(s.name) },
          onDragEnd: () => setDraggedSession(null),
          onDragOver: (e: React.DragEvent) => e.preventDefault(),
          onDrop: (e: React.DragEvent) => { e.preventDefault(); if (draggedSession && sessionsMgr.pinnedSet.has(draggedSession)) { settle(); sessionsMgr.handlePinnedReorder(draggedSession, s.name) } },
          dragging: draggedSession === s.name,
        } : {})}
      />
    )
  }

  // Keep all rows in one keyed sibling array so React preserves SessionItem state
  // when a session moves to another group.
  const liveSessionChildren: ReactNode[] = []
  for (const group of SESSION_GROUPS) {
    const members = placed.filter(row => row.group === group && !row.late)
    const present = members.filter(row => !row.gone)
    if (members.length === 0) continue
    // The numbers of the waiting sessions add up to the badge of the project.
    const waits = present.flatMap(row => sessionsMgr.getSessionWait(row.session.name) ?? [])
    const tone = waits.some(wait => wait.kind === 'needs-you') ? 'var(--sol-orange)' : 'var(--sol-yellow)'
    const folded = group === 'Quiet' && quietFolded && !searchActive
    const label = (
      <>
        {group}
        {waits.length > 0
          ? <span className="tabular-nums" style={{ color: tone }} aria-label={`${waits.length} waiting`}>{waits.length}</span>
          : <span className="tabular-nums font-normal">{present.length}</span>}
      </>
    )
    liveSessionChildren.push(group === 'Quiet' ? (
      <button key={`group:${group}`} type="button" className="session-group cursor-pointer" aria-expanded={!folded} aria-label="Quiet sessions" onClick={() => setQuietFolded(!quietFolded)}>
        <ChevronRight size={12} aria-hidden="true" style={{ transform: folded ? undefined : 'rotate(90deg)' }} />
        {label}
      </button>
    ) : <div key={`group:${group}`} className="session-group">{label}</div>)
    if (!folded) liveSessionChildren.push(...filterCollapsedRows(members, collapsedSessions).map(renderSessionItem))
  }
  liveSessionChildren.push(...placed.filter(row => row.late).map(renderSessionItem))
  if (filteredLiveSessions.length === 0) {
    liveSessionChildren.push(!sessionsMgr.loaded ? <ListSkeleton key="loading" /> : (
      <div key="empty" className="px-2 py-3 text-ui-sm text-center" style={{ color: 'var(--sol-text)' }}>
        {liveEmptyMessage}
      </div>
    ))
  }

  const liveSessionsBody = (
    <>
      <div {...holdProps}>{liveSessionChildren}</div>
      {killing !== null && (
        <ConfirmDialog
          title="Kill the session?"
          description={killing.unmanaged ? `${killing.name}: yaco did not start it. All its tmux windows end.` : killing.name}
          confirmLabel="Kill"
          danger
          onConfirm={() => { void sessionsMgr.killSession(killing) }}
          onClose={() => setKilling(null)}
        />
      )}
    </>
  )

  const sessionsBody: ReactNode = sessionTab === 'live' ? liveSessionsBody : (
    <>
      <WorkspaceHistoryList
        history={filteredHistory}
        loading={history.loading}
        resumingId={resumingId}
        projectPath={opts.projectPath}
        setResumingId={setResumingId}
        searchMatches={historySearchMatches}
        emptyMessage={historyEmptyMessage}
        onResumed={(handle) => {
          setResumingId(null)
          setSessionTab('live')
          void sessionsMgr.followStart(handle)
          clickSession(handle)
          void refreshSessions()
          void history.refresh()
        }}
        onGoLive={(liveSessionName) => {
          setSessionTab('live')
          clickSession(liveSessionName)
        }}
      />
    </>
  )

  return {
    sessionsActions,
    sessionsSearch: sessionSearchOpen ? searchBox : null,
    sessionsBody,
  }
}
