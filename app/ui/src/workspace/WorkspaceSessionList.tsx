import { useState, useRef, useEffect } from 'react'
import { Pin, Folder, FolderGit2, ChevronRight, CircleX } from 'lucide-react'
import { ProviderIcon } from '../components/SessionIcons'
import { getProviderUi, startableProviders } from '../lib/providerUi'

import { Menu, MenuDivider, MenuItem } from '../components/Menu'
import { useContextMenu } from '../components/useContextMenu'
import { BadgeCount } from '../components/BadgeCount'
import { StateMark, type StateKind } from '../components/StateMark'
import { sessionKeys } from '../lib/keys'
import { shortAge } from '../lib/shortAge'
import { sanitizeSummary } from './sanitizeSummary'
import { STARTING_SESSION_PREFIX } from './useWorkspaceSessions'
import { SearchHighlightedText } from './SearchHighlightedText'
import { fieldMatch, startAtHit, type SearchMatch } from './sessionSearch'
import { namesWorktree } from './sessionGroups'
import type { AgentSession, BlockReason } from '../types'
import type { AttentionBadge } from '../hooks/useAttention'
import { isImeKey } from '../lib/typing'

const INDENT_BASE = 0
const INDENT_STEP = 14
const GUIDE_OFFSET = 7

const INACTIVE_COLOR: React.CSSProperties = { color: 'var(--sol-text)' }
const RENAME_INPUT_STYLE: React.CSSProperties = { borderColor: 'var(--sol-accent)', color: 'inherit' }
const PIN_ICON_STYLE: React.CSSProperties = { transform: 'rotate(45deg)', transformOrigin: 'center' }

const continueProviders = startableProviders.filter(provider => provider !== 'shell')

function stateKind({ status, idleReason }: AgentSession, yourTurn: boolean): StateKind {
  if (idleReason === 'limit') return 'stopped'
  if (status === 'blocked') return 'waits'
  if (status === 'crashed' || status === 'starting') return status
  if (status === 'processing') return 'works'
  return yourTurn ? 'your-turn' : 'quiet'
}

const BLOCK_REASON_LABEL: Record<BlockReason, string> = {
  permission: 'Needs approval',
  question: 'Has a question',
  trust: 'Needs trust review',
}

// eslint-disable-next-line react-refresh/only-export-components
export function waitLabel(session: AgentSession): string | null {
  if (session.status === 'blocked') return session.blockReason ? BLOCK_REASON_LABEL[session.blockReason] : 'Needs you'
  if (session.idleReason === 'limit') return 'Usage limit'
  return session.status === 'crashed' ? `Crashed (exit ${session.exitCode ?? '?'})` : null
}

export function SessionItem({
  session,
  otherProject,
  newName,
  isActive,
  focused,
  pinned,
  dragging,
  depth = 0,
  hasChildren,
  collapsed,
  rollupBadge,
  ask,
  yourTurn = false,
  withParent = false,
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
  /** Its project, when that is not the project of the list. */
  otherProject?: string
  /** The server still renames it. */
  newName?: string
  isActive: boolean
  focused?: boolean
  pinned?: boolean
  dragging?: boolean
  depth?: number
  hasChildren?: boolean
  collapsed?: boolean
  rollupBadge?: AttentionBadge | null
  /** What the row asks besides its own state: a question beside the work, or that of a child
   *  that a collapsed parent hides. */
  ask?: string | null
  /** The session has an unread result in the bell. */
  yourTurn?: boolean
  /** Its parent has its permission request now, so nothing is for the user yet. */
  withParent?: boolean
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
  onOpenBeside?: () => void
  onContinue?: (provider: string) => void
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
      // After the animation of the phone keyboard (about 400 ms).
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

  // The name is still the synthetic id. A real session with the status 'starting' shows its own
  // name.
  const isPlaceholder = session.name.startsWith(STARTING_SESSION_PREFIX)
  const displayName = isPlaceholder ? 'Starting…' : session.name
  const summary = sanitizeSummary(session.summary, session.name)
  const lead = withParent ? 'Asked its parent' : waitLabel(session)
  const leadColor = withParent ? 'var(--sol-text-faint)' : session.status === 'crashed' ? 'var(--sol-red)' : 'var(--sol-orange)'
  const nameMatch = fieldMatch(searchMatch, 'name')
  const summaryMatch = fieldMatch(searchMatch, 'summary')
  const worktreeMatch = fieldMatch(searchMatch, 'worktree')
  const snippet = searchMatch?.snippet
  const summarySnippet = snippet?.key === 'summary' ? snippet : null
  const worktreeSnippet = snippet?.key === 'worktree' ? snippet : null
  const extraSnippet = snippet && !summarySnippet && !worktreeSnippet ? snippet : null
  const summaryText = summarySnippet?.text ?? summary
  const summaryPositions = summarySnippet?.positions ?? summaryMatch?.positions

  const companionColor = 'var(--sol-text-faint)'

  const waits = (lead !== null && !withParent) || yourTurn || !!ask
  // What the agent asks or said last, else what it was asked to do.
  const said = session.idleReason === 'limit' ? session.notice?.replace(/^You've hit your [^·]*· /, '') : session.notice
  const notice = (lead !== null || yourTurn) && !summaryMatch && !summarySnippet ? said : undefined
  const since = waitSince ?? Date.parse(session.statusEnteredAt ?? '')
  const compact = lines === 1
  const worktreeName = startAtHit(worktreeSnippet?.text ?? session.worktree ?? '', (worktreeSnippet ?? worktreeMatch)?.positions)
  const showsWorktree = !!session.worktree && !namesWorktree(session) && (!otherProject || !!worktreeMatch)
  const summaryNode = summaryText && (
    <SearchHighlightedText text={summaryText} positions={summaryPositions} />
  )
  const says = (
    <>
      {lead && <span className="font-semibold mr-1.5" style={{ color: leadColor }}>{lead}</span>}
      {!lead && ask && <span className="font-semibold mr-1.5" style={{ color: 'var(--sol-orange)' }}>{ask}</span>}
      {notice ?? summaryNode}
    </>
  )

  return (
    <div ref={itemRef} onClick={renaming ? undefined : onClick}
      data-active={isActive || undefined}
      data-focused={focused || undefined}
      data-open={isActive || undefined}
      data-selected={focused || undefined}
      data-lines={extraSnippet ? undefined : lines}
      aria-current={focused ? 'true' : undefined}
      draggable={!!onDragStart && !renaming}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
      {...menu.bind()}
      className={`session-row list-row group flex items-start gap-1.5 pr-1 py-[3px] text-ui-md ${isActive || focused ? 'text-[var(--sol-blue)]' : ''}`}
      style={{ ...((isActive || focused) ? undefined : INACTIVE_COLOR), opacity: dragging ? 0.55 : 1, ...(depth > 0 ? { paddingLeft: INDENT_BASE + depth * INDENT_STEP } : null) }}>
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
      <StateMark kind={withParent ? 'works' : stateKind(session, yourTurn)} label={lead ? (session.status === 'blocked' ? `blocked: ${lead}` : lead) : yourTurn ? (session.status === 'idle' ? 'Your turn' : 'Replied') : session.status} />
      {renaming ? (
        <input
          ref={inputRef}
          value={renameValue}
          onChange={e => setRenameValue(e.target.value)}
          onBlur={commitRename}
          onKeyDown={e => {
            if (isImeKey(e.nativeEvent)) return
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
              <span className={`truncate ${compact && !showsWorktree && !otherProject ? 'min-w-0 max-w-[75%]' : 'min-w-0'}`} title={newName ?? session.name}>
                <SearchHighlightedText text={newName ?? session.name} positions={newName ? undefined : nameMatch?.positions} className={waits ? 'font-semibold' : 'font-medium'} />
              </span>
            )}
            {shortcutIndex != null && (
              <span
                className="shrink-0 text-ui-sm tabular-nums px-1 rounded"
                style={{
                  color: 'var(--sol-text-faint)',
                  border: '1px solid var(--sol-border)',
                  background: 'var(--sol-subtle-bg)',
                }}
                title={sessionKeys(shortcutIndex)}
              >
                {shortcutIndex}
              </span>
            )}
            {session.unmanaged && (
              <span
                className="shrink-0 px-1 rounded text-ui-xs font-medium"
                style={{ color: 'var(--sol-text-faint)', backgroundColor: 'var(--sol-subtle-bg)' }}
                title="A tmux session that yaco did not start"
              >
                not managed
              </span>
            )}
            {compact && <span className="min-w-0 flex-1 truncate text-ui-sm" style={{ color: companionColor }} title={notice ?? lead ?? ask ?? undefined}>{says}</span>}
            <span className="session-line-end ml-auto flex items-center gap-1">
              {rollupBadge && <BadgeCount count={rollupBadge.count} color={rollupBadge.color} />}
              {!isPlaceholder && (
                <span className="session-end">
                  <span className="session-meta flex items-center gap-1 text-ui-xs tabular-nums" style={{ color: companionColor }}>
                    {pinned && <Pin size={10} aria-label="Pinned" style={PIN_ICON_STYLE} />}
                    {otherProject && (
                      <span className="session-place items-center gap-1" title={otherProject}>
                        <span aria-hidden="true" className="truncate max-w-[14ch]">
                          <SearchHighlightedText text={otherProject} positions={fieldMatch(searchMatch, 'project')?.positions} />
                        </span>
                        <Folder size={11} className="shrink-0" aria-label={`project ${otherProject}`} />
                      </span>
                    )}
                    {session.worktree && (
                      <span className={`items-center gap-1 ${showsWorktree ? 'session-place' : 'flex'}`} title={session.worktree}>
                        {showsWorktree && (
                          <span aria-hidden="true" className="truncate max-w-[14ch]">
                            <SearchHighlightedText {...worktreeName} />
                          </span>
                        )}
                        <FolderGit2 size={11} className="shrink-0" aria-label={`worktree ${session.worktree}`} />
                      </span>
                    )}
                    <span className="w-3" style={{ color: isActive || focused ? 'var(--sol-blue)' : 'var(--sol-text)' }}><ProviderIcon provider={session.provider} className="w-3 h-3" /></span>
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
                      className="session-action text-[var(--sol-text-faint)] hover:text-[var(--sol-red)] focus-visible:text-[var(--sol-red)] hover:bg-[var(--sol-red)]/10"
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
            <div className={`text-ui-sm ${lines === 3 ? 'line-clamp-2' : 'truncate'}`} title={notice ?? lead ?? ask ?? undefined}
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
          <MenuDivider />
          <MenuItem label="Kill" danger onClick={() => { menu.close(); onKill() }} />
        </Menu>
      )}
    </div>
  )
}
