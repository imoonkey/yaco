import { useState, useRef, useEffect } from 'react'
import { Pin, FolderGit2, ChevronRight, CircleX } from 'lucide-react'
import { ProviderIcon } from '../components/SessionIcons'
import { getProviderUi, startableProviders } from '../lib/providerUi'

import { Menu, MenuItem } from '../components/Menu'
import { useContextMenu } from '../components/useContextMenu'
import { BadgeCount } from '../components/BadgeCount'
import { sanitizeSummary } from './sanitizeSummary'
import { STARTING_SESSION_PREFIX } from './useWorkspaceSessions'
import { SearchHighlightedText } from './SearchHighlightedText'
import { fieldMatch, type SearchMatch } from './sessionSearch'
import { namesWorktree } from './sessionGroups'
import type { AgentSession, BlockReason, SessionStatus } from '../types'
import type { AttentionBadge } from '../hooks/useAttention'

// Indentation geometry for nested (parent → child) sessions. Each child level is
// indented one step so the dashed guide columns read as a hierarchy. The first
// column holds the collapse toggle of a parent, the second one the state mark.
const INDENT_BASE = 4
const INDENT_STEP = 14
// Dashed guide column sits centred in the indent step, left of the child icon.
const GUIDE_OFFSET = 7

// Static style constants extracted from render
const INACTIVE_COLOR: React.CSSProperties = { color: 'var(--sol-text)' }
// Focused row (the active terminal's session): an inset left accent bar marks
// "you are here". Inset box-shadow draws inside the radius with no layout shift,
// so it never nudges the indent guides or row text.
const FOCUS_ACCENT: React.CSSProperties = { boxShadow: 'inset 2px 0 0 0 var(--sol-blue)' }
const SESSION_TRANSITION: React.CSSProperties = { transition: 'background-color 120ms cubic-bezier(0.2, 0, 0, 1), box-shadow 120ms cubic-bezier(0.2, 0, 0, 1)' }
const RENAME_INPUT_STYLE: React.CSSProperties = { borderColor: 'var(--sol-accent)', color: 'inherit' }
const PIN_ICON_STYLE: React.CSSProperties = { transform: 'rotate(45deg)', transformOrigin: 'center' }

const continueProviders = startableProviders.filter(provider => provider !== 'shell')

/** The state as a shape and a color: a disk waits for the user, an open ring works, a check
 *  mark is the turn of the user, a cross is dead, a thin ring is quiet. */
function StateMark({ status, yourTurn, label }: { status: SessionStatus; yourTurn: boolean; label: string }) {
  const works = status === 'processing' || status === 'starting'
  const mark = status === 'blocked' ? <circle cx="6" cy="6" r="5" fill="var(--sol-orange)" />
    : status === 'crashed' ? <path d="M2.5 2.5 9.5 9.5 M9.5 2.5 2.5 9.5" stroke="var(--sol-red)" strokeWidth="2.4" strokeLinecap="round" />
      : works ? <circle cx="6" cy="6" r="4" fill="none" stroke={status === 'starting' ? 'var(--sol-yellow)' : 'var(--sol-cyan)'} strokeWidth="2.2" strokeDasharray="18 7.2" strokeLinecap="round" />
        : yourTurn ? <path d="M2 6.4 4.8 9.2 10 3" fill="none" stroke="var(--sol-yellow)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          : <circle cx="6" cy="6" r="3.2" fill="none" stroke="var(--sol-text-faint)" strokeWidth="1.2" />
  return (
    <span aria-label={label} className={`shrink-0 mt-[3px] ${works ? 'status-pulse' : ''}`}>
      <svg width="12" height="12" viewBox="0 0 12 12" className="block" aria-hidden="true">{mark}</svg>
    </span>
  )
}

function shortAge(since: number): string {
  const minutes = Math.floor((Date.now() - since) / 60_000)
  if (Number.isNaN(minutes)) return ''
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  return minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`
}

// Reason a blocked session is waiting → human-readable badge / a11y text.
const BLOCK_REASON_LABEL: Record<BlockReason, string> = {
  permission: 'Needs approval',
  question: 'Has a question',
  trust: 'Needs trust review',
}

/** What a blocked or crashed session says about itself. */
// eslint-disable-next-line react-refresh/only-export-components
export function waitLabel(session: AgentSession): string | null {
  if (session.status === 'blocked') return session.blockReason ? BLOCK_REASON_LABEL[session.blockReason] : 'Needs you'
  return session.status === 'crashed' ? `Crashed (exit ${session.exitCode ?? '?'})` : null
}

export function SessionItem({
  session,
  isActive,
  focused,
  pinned,
  dragging,
  depth = 0,
  hasChildren,
  collapsed,
  rollupBadge,
  hiddenAsk,
  yourTurn = false,
  waitSince,
  lines = 2,
  shortcutIndex,
  searchMatch,
  onClick,
  onKill,
  onPin,
  onToggleCollapse,
  onRename,
  onOpenBeside,
  onContinue,
  onMarkSubtreeRead,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}: {
  session: AgentSession
  isActive: boolean
  /** This session is bound to the FOCUSED terminal (the one you're driving).
   *  A strict subset of isActive; drives the deeper wash + left accent bar. */
  focused?: boolean
  pinned?: boolean
  dragging?: boolean
  depth?: number
  hasChildren?: boolean
  collapsed?: boolean
  // Subtree rollup badge (count + worst-tier color), shown only on a collapsed
  // parent. Never recolors the self-only status dot.
  rollupBadge?: AttentionBadge | null
  /** The most urgent child that a collapsed parent hides, and what it asks. */
  hiddenAsk?: string | null
  /** The session has an unread result in the bell. */
  yourTurn?: boolean
  /** When the wait in the bell began (epoch ms); it orders the list. */
  waitSince?: number
  /** Height of the row. The list decides it, so that a new state does not move the rows below. */
  lines?: 1 | 2 | 3
  shortcutIndex?: number | null
  searchMatch?: SearchMatch | null
  onClick: () => void
  onKill: () => void
  onPin?: () => void
  onToggleCollapse?: () => void
  onRename?: (newName: string) => void
  /** Open this session in a NEW terminal beside the active one (1-per-session
   *  guarded in the command). Undefined → no affordance (e.g. mobile). */
  onOpenBeside?: () => void
  /** Start a session of `provider` that goes on with the work of this one. */
  onContinue?: (provider: string) => void
  // Parent-only: ack this session + its whole subtree (clears Ready/REVIEW for
  // every descendant). Supplied only for sessions with children; the MenuItem
  // renders only when present.
  onMarkSubtreeRead?: () => void
  onDragStart?: (e: React.DragEvent) => void
  onDragEnd?: () => void
  onDragOver?: (e: React.DragEvent) => void
  onDrop?: (e: React.DragEvent) => void
}) {
  const [renaming, setRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const menu = useContextMenu()
  const inputRef = useRef<HTMLInputElement>(null)
  const itemRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (renaming && inputRef.current) {
      inputRef.current.focus({ preventScroll: true })
      // Delay scroll until after mobile keyboard animation (~400ms)
      setTimeout(() => inputRef.current?.scrollIntoView({ block: 'nearest' }), 400)
    }
  }, [renaming])

  useEffect(() => {
    if (focused) itemRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [focused])

  const startRename = () => {
    menu.close()
    setRenameValue(session.name)
    setRenaming(true)
  }

  const commitRename = () => {
    setRenaming(false)
    const trimmed = renameValue.trim()
    if (trimmed && trimmed !== session.name && onRename) {
      onRename(trimmed)
    }
  }

  // A placeholder row is the optimistic stand-in shown the instant the user clicks
  // "new session": its name is still a synthetic `__starting__:<provider>:<n>` id
  // (the server hasn't returned the real handle). The provider icon + pulsing dot
  // already say which agent is spinning up, so the visible label is a friendly
  // "Starting…" until the real session reconciles. (A real server session can also
  // report 'starting' status with a proper name — that one renders normally.)
  const isPlaceholder = session.name.startsWith(STARTING_SESSION_PREFIX)
  const displayName = isPlaceholder ? 'Starting…' : session.name
  const summary = sanitizeSummary(session.summary, session.name)
  const lead = waitLabel(session)
  const nameMatch = fieldMatch(searchMatch, 'name')
  const summaryMatch = fieldMatch(searchMatch, 'summary')
  const worktreeMatch = fieldMatch(searchMatch, 'worktree')
  const snippet = searchMatch?.snippet
  const summarySnippet = snippet?.key === 'summary' ? snippet : null
  const worktreeSnippet = snippet?.key === 'worktree' ? snippet : null
  const extraSnippet = snippet && !summarySnippet && !worktreeSnippet ? snippet : null
  const summaryText = summarySnippet?.text ?? summary
  const summaryPositions = summarySnippet?.positions ?? summaryMatch?.positions
  const worktreeText = worktreeSnippet?.text ?? session.worktree ?? ''

  // Three visual tiers by background depth: closed (hover only) → open in a
  // terminal (faint blue wash) → focused (deeper wash + left accent bar). Open
  // and focused share the dark text; the wash alpha and accent bar separate them.
  const rowTone = focused
    ? 'bg-[var(--sol-blue)]/20 text-[var(--sol-text-dark)]'
    : isActive
      ? 'bg-[var(--sol-blue)]/10 text-[var(--sol-text-dark)]'
      : 'hover:bg-sol-hover-bg'

  const companionColor = isActive || focused ? 'var(--sol-text)' : 'var(--sol-text-faint)'

  const waits = lead !== null || yourTurn || !!hiddenAsk
  // What the agent asks or said last, else what it was asked to do.
  const notice = (lead !== null || yourTurn) && !summaryMatch && !summarySnippet ? session.notice : undefined
  const since = waitSince ?? Date.parse(session.statusEnteredAt ?? '')
  const reasonColor = (color: string) => focused ? 'var(--sol-text-dark)' : color
  const compact = lines === 1
  const worktreeIcon = !worktreeMatch && namesWorktree(session)
  const summaryNode = summaryText && (
    <SearchHighlightedText text={summaryText} positions={summaryPositions} />
  )
  const says = (
    <>
      {lead && <span className="font-semibold mr-1.5" style={{ color: reasonColor(session.status === 'crashed' ? 'var(--sol-red)' : 'var(--sol-orange)') }}>{lead}</span>}
      {!lead && hiddenAsk && <span className="font-semibold mr-1.5" style={{ color: reasonColor('var(--sol-orange)') }}>{hiddenAsk}</span>}
      {session.worktree && !worktreeIcon && (
        <span className="mr-1.5 whitespace-nowrap">
          <FolderGit2 size={10} className="inline align-[-1px] mr-0.5" />
          <SearchHighlightedText text={worktreeText} positions={worktreeSnippet?.positions ?? worktreeMatch?.positions} />
        </span>
      )}
      {notice ?? summaryNode}
    </>
  )

  return (
    <div ref={itemRef} onClick={renaming ? undefined : onClick}
      data-active={isActive || undefined}
      data-focused={focused || undefined}
      data-lines={extraSnippet ? undefined : lines}
      aria-current={focused ? 'true' : undefined}
      draggable={!!onDragStart && !renaming}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
      {...menu.bind()}
      className={`session-row group relative flex items-start gap-1.5 pl-1 pr-2 py-[3px] rounded cursor-pointer text-ui-md ${rowTone}`}
      style={{ ...((isActive || focused) ? undefined : INACTIVE_COLOR), ...(focused ? FOCUS_ACCENT : null), opacity: dragging ? 0.55 : 1, ...(depth > 0 ? { paddingLeft: INDENT_BASE + depth * INDENT_STEP } : null), ...SESSION_TRANSITION }}>
      {depth > 0 && Array.from({ length: depth }, (_, level) => (
        <span
          key={level}
          aria-hidden
          className="absolute top-0 bottom-0 pointer-events-none"
          style={{ left: INDENT_BASE + level * INDENT_STEP + GUIDE_OFFSET, borderLeft: '1px dashed var(--sol-muted)', opacity: 0.6 }}
        />
      ))}
      {hasChildren ? (
        <button
          onClick={e => { e.stopPropagation(); onToggleCollapse?.() }}
          className="session-toggle shrink-0 w-3.5 h-[18px] flex items-center justify-center cursor-pointer rounded hover:bg-[var(--sol-subtle-bg-active)]"
          style={{ color: companionColor }}
          title={collapsed ? 'Expand' : 'Collapse'}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${session.name}`}
          aria-expanded={!collapsed}
        >
          <ChevronRight size={12} aria-hidden="true" style={{ transform: collapsed ? undefined : 'rotate(90deg)' }} />
        </button>
      ) : <span className="shrink-0 w-3.5" />}
      <StateMark status={session.status} yourTurn={yourTurn} label={lead ? (session.status === 'blocked' ? `blocked: ${lead}` : lead) : yourTurn ? (session.status === 'idle' ? 'Your turn' : 'Replied') : session.status} />
      {renaming ? (
        <input
          ref={inputRef}
          value={renameValue}
          onChange={e => setRenameValue(e.target.value)}
          onBlur={commitRename}
          onKeyDown={e => {
            if (e.key === 'Enter') commitRename()
            if (e.key === 'Escape') setRenaming(false)
          }}
          onClick={e => e.stopPropagation()}
          className="min-w-0 flex-1 bg-transparent border-b outline-none text-ui-md"
          style={RENAME_INPUT_STYLE}
        />
      ) : (
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 h-[18px]">
            {isPlaceholder ? (
              <span className="font-medium" style={{ color: companionColor }}>{displayName}</span>
            ) : (
              <span className={`truncate ${compact ? 'shrink-0 max-w-[75%]' : 'min-w-0'}`} title={session.name}>
                <SearchHighlightedText text={session.name} positions={nameMatch?.positions} className={waits ? 'font-semibold text-[var(--sol-text-dark)]' : 'font-medium'} />
              </span>
            )}
            {shortcutIndex != null && (
              <span
                className="shrink-0 text-ui-sm tabular-nums px-1 rounded"
                style={{
                  color: 'var(--sol-text)',
                  border: '1px solid var(--sol-border)',
                  background: 'var(--sol-subtle-bg)',
                }}
                title={`Cmd+Ctrl+${shortcutIndex}`}
              >
                {shortcutIndex}
              </span>
            )}
            {session.unmanaged && (
              <span
                className="shrink-0 px-1 rounded text-ui-xs font-medium"
                style={{ color: 'var(--sol-text)', backgroundColor: 'var(--sol-subtle-bg)' }}
                title="A tmux session that yaco did not start"
              >
                not managed
              </span>
            )}
            {compact && <span className="min-w-0 truncate text-ui-sm" style={{ color: companionColor }} title={notice ?? lead ?? hiddenAsk ?? undefined}>{says}</span>}
            <span className="ml-auto shrink-0 flex items-center gap-1">
              {rollupBadge && <BadgeCount count={rollupBadge.count} color={rollupBadge.color} />}
              {!isPlaceholder && (
                <span className="session-end">
                  <span className="session-meta flex items-center gap-1 text-ui-xs tabular-nums" style={{ color: companionColor }}>
                    {pinned && <Pin size={10} aria-label="Pinned" style={PIN_ICON_STYLE} />}
                    {worktreeIcon && <FolderGit2 size={11} aria-label={`worktree ${session.worktree}`} />}
                    <span className="grayscale opacity-75"><ProviderIcon provider={session.provider} className="w-3 h-3" /></span>
                    <span className="min-w-[20px] text-right" title={since ? `Since ${new Date(since).toLocaleString()}` : undefined}>{shortAge(since)}</span>
                  </span>
                  <span className="session-actions">
                    {onPin && (
                      <button
                        onClick={e => { e.stopPropagation(); onPin() }}
                        className="session-action hover:bg-[var(--sol-subtle-bg-active)]"
                        style={{ color: pinned ? 'var(--sol-blue)' : companionColor }}
                        title={pinned ? 'Unpin' : 'Pin to top'}
                        aria-label={`${pinned ? 'Unpin' : 'Pin'} ${displayName}`}
                      >
                        <Pin size={12} style={PIN_ICON_STYLE} aria-hidden="true" />
                      </button>
                    )}
                    <button
                      onClick={e => { e.stopPropagation(); onKill() }}
                      className="session-action hover:text-[var(--sol-red)] focus-visible:text-[var(--sol-red)] hover:bg-[var(--sol-red)]/10"
                      title={`Kill ${displayName}`}
                      aria-label={`Kill session ${displayName}`}
                    >
                      <CircleX size={14} strokeWidth={1.8} aria-hidden="true" />
                    </button>
                  </span>
                </span>
              )}
            </span>
          </div>
          {!compact && (
            <div className={`text-ui-sm ${lines === 3 ? 'line-clamp-2' : 'truncate'}`} title={notice ?? lead ?? hiddenAsk ?? undefined}
              style={{ color: waits ? 'var(--sol-text)' : companionColor, lineHeight: 'var(--lh-tight)' }}>
              {says}
            </div>
          )}
          {extraSnippet && (
            <div className="text-ui-sm mt-0.5 truncate" style={{ color: companionColor }}>
              <span className="uppercase text-ui-xs mr-1">{extraSnippet.label}:</span>
              <SearchHighlightedText text={extraSnippet.text} positions={extraSnippet.positions} />
            </div>
          )}
        </div>
      )}
      {!isPlaceholder && menu.position && (
        <Menu position={menu.position} exiting={menu.exiting} armed={menu.armed} focusOnOpen={menu.focusOnOpen} onExitDone={menu.onExitDone}>
          {onPin && <MenuItem label={pinned ? 'Unpin' : 'Pin to top'} onClick={() => { menu.close(); onPin() }} />}
          {onRename && <MenuItem label="Rename" onClick={startRename} />}
          {onOpenBeside && <MenuItem label="Open beside" onClick={() => { menu.close(); onOpenBeside() }} />}
          {onContinue && continueProviders.map(provider => (
            <MenuItem
              key={provider}
              label={`Continue in ${getProviderUi(provider).label}${provider === session.provider ? ' (fresh context)' : ''}`}
              onClick={() => { menu.close(); onContinue(provider) }}
            />
          ))}
          {hasChildren && onMarkSubtreeRead && (
            <MenuItem label="Mark subtree read" onClick={() => { onMarkSubtreeRead(); menu.close() }} />
          )}
          <MenuItem label="Kill" danger onClick={() => { menu.close(); onKill() }} />
        </Menu>
      )}
    </div>
  )
}
