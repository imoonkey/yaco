import { useState, useRef, useEffect } from 'react'
import { Pin, FolderGit2, CornerDownLeft, CircleX } from 'lucide-react'
import { ProviderIcon } from '../components/SessionIcons'
import { getProviderUi, startableProviders } from '../lib/providerUi'

import { Menu, MenuItem } from '../components/Menu'
import { useContextMenu } from '../components/useContextMenu'
import { BadgeCount } from '../components/BadgeCount'
import { sanitizeSummary } from './sanitizeSummary'
import { STARTING_SESSION_PREFIX } from './useWorkspaceSessions'
import { SearchHighlightedText } from './SearchHighlightedText'
import { fieldMatch, type SearchMatch } from './sessionSearch'
import type { AgentSession, BlockReason, SessionStatus } from '../types'
import type { AttentionBadge } from '../hooks/useAttention'

// Indentation geometry for nested (parent → child) sessions. Each child level is
// indented one step so the dashed guide columns read as a hierarchy. The provider
// icon leads the row; a parent's icon doubles as the collapse toggle, with a small
// triangle badge in its corner.
const INDENT_BASE = 8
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

const STATUS_DOT_CLASS: Record<SessionStatus, string> = {
  processing: 'bg-[var(--sol-cyan)] status-pulse',
  idle: 'bg-[var(--sol-base1)]',
  starting: 'bg-[var(--sol-yellow)] status-pulse',
  // Distinct from processing's cyan glow: orange "needs you" dot with an
  // opacity pulse so a waiting session reads as attention, not activity.
  blocked: 'bg-[var(--sol-orange)] animate-pulse',
  // Terminal: a crash is a dead session. Solid red, no pulse (not activity).
  crashed: 'bg-[var(--sol-red)]',
}

// Reason a blocked session is waiting → human-readable badge / a11y text.
const BLOCK_REASON_LABEL: Record<BlockReason, string> = {
  permission: 'needs approval',
  question: 'has a question',
  trust: 'needs trust review',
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
  yourTurn,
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
  // Owned-idle "↩ your turn" chip — distinct from the neutral idle status dot.
  yourTurn?: boolean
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
  const blockLabel = session.status === 'blocked'
    ? session.blockReason ? BLOCK_REASON_LABEL[session.blockReason] : 'needs you'
    : null
  const crashLabel = session.status === 'crashed'
    ? `Crashed (exit ${session.exitCode ?? '?'})`
    : null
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

  return (
    <div ref={itemRef} onClick={renaming ? undefined : onClick}
      data-active={isActive || undefined}
      data-focused={focused || undefined}
      aria-current={focused ? 'true' : undefined}
      draggable={!!onDragStart && !renaming}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
      {...menu.bind()}
      className={`group relative flex items-center gap-2 px-2 py-0.5 rounded cursor-pointer text-ui-md ${rowTone}`}
      style={{ ...((isActive || focused) ? undefined : INACTIVE_COLOR), ...(focused ? FOCUS_ACCENT : null), opacity: dragging ? 0.55 : 1, ...(depth > 0 ? { paddingLeft: INDENT_BASE + depth * INDENT_STEP } : null), ...SESSION_TRANSITION }}>
      {depth > 0 && Array.from({ length: depth }, (_, level) => (
        <span
          key={level}
          aria-hidden
          className="absolute top-0 bottom-0 pointer-events-none"
          style={{ left: INDENT_BASE + level * INDENT_STEP + GUIDE_OFFSET, borderLeft: '1px dashed var(--sol-muted)', opacity: 0.6 }}
        />
      ))}
      {onPin && (
        <button
          onClick={e => { e.stopPropagation(); if (!isPlaceholder) onPin() }}
          className={`shrink-0 cursor-pointer hover:opacity-80 ${isPlaceholder ? 'invisible pointer-events-none' : ''}`}
          title={pinned ? 'Unpin' : 'Pin to top'}
          aria-hidden={isPlaceholder || undefined}
          tabIndex={isPlaceholder ? -1 : undefined}
          style={{ color: pinned ? 'var(--sol-blue)' : 'var(--sol-muted)' }}
        >
          <Pin size={12} style={PIN_ICON_STYLE} />
        </button>
      )}
      {hasChildren ? (
        <button
          onClick={e => { e.stopPropagation(); onToggleCollapse?.() }}
          className="relative shrink-0 cursor-pointer hover:opacity-80"
          title={collapsed ? 'Expand' : 'Collapse'}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${session.name}`}
          aria-expanded={!collapsed}
        >
          <ProviderIcon provider={session.provider} className="w-4 h-4" />
          <span
            aria-hidden
            className="absolute -bottom-0.5 -right-0.5 flex items-center justify-center w-3 h-3 rounded-full"
            style={{ background: 'var(--sol-blue)', color: 'var(--sol-bg)', boxShadow: '0 0 0 1.5px var(--sol-sidebar-bg)' }}
          >
            <svg width="8" height="8" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
              <path d={collapsed ? 'M3.5 2 L8 5 L3.5 8 Z' : 'M2 3.5 L8 3.5 L5 8 Z'} />
            </svg>
          </span>
        </button>
      ) : (
        <ProviderIcon provider={session.provider} className="w-4 h-4 shrink-0" />
      )}
      <span className={`w-2 h-2 rounded-full shrink-0 ${STATUS_DOT_CLASS[session.status] ?? 'bg-[var(--sol-base1)]'}`} aria-label={crashLabel ?? (blockLabel ? `blocked: ${blockLabel}` : session.status)} />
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
          <div className="line-clamp-2">
            {isPlaceholder ? (
              <span className="font-medium" style={{ color: 'var(--sol-text-faint)' }}>{displayName}</span>
            ) : (
              <SearchHighlightedText text={session.name} positions={nameMatch?.positions} className="font-medium" />
            )}
            {shortcutIndex != null && (
              <span
                className="text-ui-sm tabular-nums px-1 rounded ml-1.5 align-middle"
                style={{
                  color: 'var(--sol-text-faint)',
                  border: '1px solid var(--sol-border)',
                  background: 'var(--sol-subtle-bg)',
                }}
                title={`Cmd+Ctrl+${shortcutIndex}`}
              >
                {shortcutIndex}
              </span>
            )}
            {session.worktree && (
              <span
                className="inline-flex items-center gap-0.5 px-1 py-px rounded text-ui-xs font-medium ml-1.5 align-middle"
                style={{ color: 'var(--sol-text-faint)', backgroundColor: 'var(--sol-subtle-bg)' }}
              >
                <FolderGit2 size={9} />
                <SearchHighlightedText text={worktreeText} positions={worktreeSnippet?.positions ?? worktreeMatch?.positions} />
              </span>
            )}
            {session.unmanaged && (
              <span
                className="inline-flex items-center px-1 py-px rounded text-ui-xs font-medium ml-1.5 align-middle"
                style={{ color: 'var(--sol-text-faint)', backgroundColor: 'var(--sol-subtle-bg)' }}
                title="A tmux session that yaco did not start"
              >
                not managed
              </span>
            )}
            {blockLabel && (
              <span
                className="inline-flex items-center px-1 py-px rounded text-ui-xs font-medium ml-1.5 align-middle"
                style={{ color: 'var(--sol-orange)', backgroundColor: 'color-mix(in srgb, var(--sol-orange) 14%, var(--sol-sidebar-bg))' }}
                title={blockLabel}
                aria-label={blockLabel}
              >
                {blockLabel}
              </span>
            )}
            {crashLabel && (
              <span
                className="inline-flex items-center px-1 py-px rounded text-ui-xs font-medium ml-1.5 align-middle"
                style={{ color: 'var(--sol-red)', backgroundColor: 'color-mix(in srgb, var(--sol-red) 14%, var(--sol-sidebar-bg))' }}
                title={crashLabel}
                aria-label={crashLabel}
              >
                {crashLabel}
              </span>
            )}
            {yourTurn && (
              <span
                className="inline-flex items-center gap-0.5 px-1 py-px rounded text-ui-xs font-medium ml-1.5 align-middle"
                style={{ color: 'var(--sol-yellow)', backgroundColor: 'color-mix(in srgb, var(--sol-yellow) 16%, var(--sol-sidebar-bg))' }}
                title={session.status === 'idle' ? 'Your turn — this session is waiting on your review' : 'It answered you, and goes on with its work'}
                aria-label={session.status === 'idle' ? 'Your turn' : 'Replied'}
              >
                <CornerDownLeft size={9} />
                {session.status === 'idle' ? 'your turn' : 'replied'}
              </span>
            )}
            {summary && (
              <SearchHighlightedText
                text={summaryText}
                positions={summaryPositions}
                className="text-ui-sm ml-1.5"
                style={{ color: focused ? 'var(--sol-text)' : 'var(--sol-text-faint)' }}
              />
            )}
          </div>
          {extraSnippet && (
            <div className="text-ui-sm mt-0.5 truncate" style={{ color: 'var(--sol-text-faint)' }}>
              <span className="uppercase text-ui-xs mr-1" style={{ color: 'var(--sol-text-faint)' }}>{extraSnippet.label}:</span>
              <SearchHighlightedText text={extraSnippet.text} positions={extraSnippet.positions} />
            </div>
          )}
        </div>
      )}
      <span className="flex items-center gap-1 shrink-0">
        {rollupBadge && <BadgeCount count={rollupBadge.count} color={rollupBadge.color} />}
        {!isPlaceholder && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              onKill()
            }}
            className="shrink-0 inline-flex items-center justify-center w-[18px] h-[20px] rounded-md cursor-pointer text-[var(--sol-text-faint)] transition-colors hover:text-[var(--sol-red)] focus-visible:text-[var(--sol-red)] hover:bg-[var(--sol-red)]/8 focus-visible:bg-[var(--sol-red)]/8"
            title={`Kill ${displayName}`}
            aria-label={`Kill session ${displayName}`}
          >
            <CircleX size={15} strokeWidth={1.8} aria-hidden="true" />
          </button>
        )}
      </span>
      {!isPlaceholder && menu.position && (onRename || onOpenBeside || onContinue || (hasChildren && onMarkSubtreeRead)) && (
        <Menu position={menu.position} exiting={menu.exiting} armed={menu.armed} focusOnOpen={menu.focusOnOpen} onExitDone={menu.onExitDone}>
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
        </Menu>
      )}
    </div>
  )
}
