// WorktreePicker — the Files-panel-body worktree selector (design: §P2…§P2e).
//
// Mirrors the Changes "Compare ref" interaction (ChangesPanel + CompareRefPicker): the
// picker renders INLINE in the panel body as an accent box (accent top-border + tinted
// bg), pushing the file tree down — NOT a floating dropdown. The non-default state for a
// worktree is APP state, not a UI mode:
//
//   - PRIMARY active (`activeWorktree === null`) and CLOSED: nothing renders — exactly as
//     Compare ref shows nothing when not comparing. The Files header's `GitBranch` toggle
//     is the entry point that opens the inline list.
//   - A NON-PRIMARY worktree active and CLOSED: a persistent collapsed INDICATOR box
//     renders atop the Files body AT ALL TIMES (tree and search mode) — the reminder, the
//     analogue of the CompareRefPicker box that stays shown while in compare mode. It
//     carries the worktree's branch + dirty/ahead-behind, an `X` that REMOVES the worktree
//     (`onSelect(null)` → back to primary, like Compare ref's exit-to-default), and is
//     itself a trigger that opens the list.
//   - OPEN (header toggle on, any state): the accent box wraps the full worktree LIST
//     inline — every worktree as a row. The list is git-sourced (P1: `useProjectWorktrees`),
//     so manually-created and task-less worktrees appear. Selecting a row calls
//     `onSelect(id | null)` (primary → `null`) and closes. For a non-primary worktree the
//     indicator row stays above the list while open, so its region/chevron is always a
//     non-select close path — the only one in search mode, where the header has no toggle.
//
// Inline rendering needs no `position:fixed` anchor, no `autoFocusRef`/`restoreFocus`: the
// list lives in the panel flow, and closing it never restores focus to the header button,
// so the P2d stray-Enter-reopen regression cannot occur.
import { Bot, GitBranch, Check, ChevronDown, X } from 'lucide-react'
import type { AgentSession } from '../types'
import type { WorktreeInfo } from '../hooks/useProjectWorktrees'

interface WorktreePickerProps {
  worktrees: WorktreeInfo[]
  /** The selected worktree's absolute-path id, or null for the primary checkout. */
  activeWorktree: string | null
  /** The sessions of the project; null until the first poll. */
  sessions: AgentSession[] | null
  /** Bind a worktree by id; null returns to the primary checkout. */
  onSelect: (id: string | null) => void
  /** Whether the inline list is expanded (lives in FilesPanel's module store — the
   *  header toggle and this body region are PanelFrame siblings). */
  open: boolean
  onOpenChange: (open: boolean) => void
}

// The shared accent box — CompareRefPicker styling. Both the collapsed indicator and the
// open list use it so the two states read as one surface.
const ACCENT_BOX = 'mx-1 mt-1 rounded-md'
const ACCENT_BOX_STYLE: React.CSSProperties = {
  borderTop: '2px solid var(--sol-accent)',
  backgroundColor: 'color-mix(in srgb, var(--sol-accent) 3%, var(--sol-bg))',
}

/** Resolve the currently-selected worktree: the one whose id matches the selection,
 *  else the primary, else the first listed. The primary fallback runs even when
 *  `activeWorktree` is a non-null id no longer registered (a stale selection App clears
 *  on its next pass) — so a gone worktree reads as "on primary" (no indicator) and the
 *  header tooltip never names a worktree that has gone away. */
// eslint-disable-next-line react-refresh/only-export-components
export function currentWorktreeEntry(
  worktrees: WorktreeInfo[], activeWorktree: string | null,
): WorktreeInfo | null {
  if (worktrees.length === 0) return null
  return worktrees.find(wt => wt.id === activeWorktree)
    ?? worktrees.find(wt => wt.isPrimary)
    ?? worktrees[0]
}

/** The names of the sessions that work in a linked worktree. The primary checkout
 *  contains the worktree folder, so a path below it says nothing: it has none. */
function sessionNamesIn(wt: WorktreeInfo, sessions: AgentSession[]): string[] {
  if (wt.isPrimary) return []
  return sessions
    .filter(s => s.sessionPath === wt.id || s.sessionPath?.startsWith(`${wt.id}/`))
    .map(s => s.name)
}

/** Sessions, "merged", ahead/behind and the dirty dot, shared by the indicator box and the
 *  list rows. "merged" waits for the sessions: with an agent at work, a new worktree would
 *  look finished as soon as main moves. */
function WorktreeMeta({ wt, sessions }: { wt: WorktreeInfo; sessions: AgentSession[] | null }) {
  const names = sessionNamesIn(wt, sessions ?? [])
  const merged = sessions !== null && names.length === 0 && !wt.isPrimary && wt.ahead === 0 && wt.behind > 0
  return (
    <>
      {names.length > 0 && (
        <span
          className="flex items-center gap-0.5 text-ui-2xs tabular-nums shrink-0"
          style={{ color: 'var(--sol-text-faint)' }}
          title={`Sessions: ${names.join(', ')}`}
        >
          <Bot size={11} />{names.length}
        </span>
      )}
      {merged && (
        <span
          className="text-ui-2xs shrink-0"
          style={{ color: 'var(--sol-text-faint)' }}
          title="main has all commits of this branch"
        >
          merged
        </span>
      )}
      {(wt.ahead > 0 || wt.behind > 0) && (
        <span className="text-ui-2xs tabular-nums shrink-0 whitespace-nowrap" style={{ color: 'var(--sol-text-faint)' }}>
          {wt.ahead > 0 && `↑${wt.ahead}`}{wt.ahead > 0 && wt.behind > 0 && ' '}{wt.behind > 0 && `↓${wt.behind}`}
        </span>
      )}
      {wt.dirty && (
        <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: 'var(--sol-warning)' }} />
      )}
    </>
  )
}

export function WorktreePicker({ worktrees, activeWorktree, sessions, onSelect, open, onOpenChange }: WorktreePickerProps) {
  // Nothing to pick (non-git project, or the list is still loading): render no
  // affordance. The header toggle guards on the same count.
  if (worktrees.length === 0) return null

  // Canonical selection: a gone/stale id resolves to primary (currentWorktreeEntry), so
  // the indicator, the header title, and the open list's `Check` all agree. The `??` only
  // satisfies the type — currentWorktreeEntry always resolves once `worktrees` is non-empty.
  const current = currentWorktreeEntry(worktrees, activeWorktree) ?? worktrees[0]
  const onPrimary = current.isPrimary

  // CLOSED + primary: nothing persistent — exactly as Compare ref shows nothing when not
  // comparing. (A non-primary worktree keeps its reminder; an open list always renders.)
  if (!open && onPrimary) return null

  return (
    <div className={ACCENT_BOX} style={ACCENT_BOX_STYLE}>
      {/* Indicator row — the persistent reminder for a non-primary worktree. Shown while
          CLOSED (the reminder) AND while OPEN, so its region/chevron stays a non-select
          close path — the ONLY one in search mode, where the header has no toggle and
          DialogShell's Escape/outside-click is gone. The X removes the worktree (→
          primary) and closes. Primary has no reminder, so its box (only ever opened from
          the tree-mode header toggle) shows just the list. */}
      {!onPrimary && (
        <div className="flex items-center h-[24px] mx-1 my-1 gap-1">
          <button
            type="button"
            aria-label={`Worktree: ${current.branch}`}
            aria-expanded={open}
            className="flex flex-1 min-w-0 items-center h-full cursor-pointer rounded-sm px-1 gap-1.5"
            style={{ transition: 'background-color 120ms' }}
            onClick={() => onOpenChange(!open)}
            onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--sol-hover-bg)')}
            onMouseLeave={e => (e.currentTarget.style.backgroundColor = '')}
          >
            <span
              className="shrink-0 text-ui-2xs uppercase tracking-wider font-semibold"
              style={{ color: 'var(--sol-text)' }}
            >worktree</span>
            <span
              className="flex-1 text-ui-md truncate font-medium text-left"
              style={{ color: 'var(--sol-text-dark)', fontFamily: 'var(--font-mono)', letterSpacing: '-0.01em' }}
            >{current.branch}</span>
            <WorktreeMeta wt={current} sessions={sessions} />
            <ChevronDown
              size={10}
              className="shrink-0"
              style={{
                color: open ? 'var(--sol-accent)' : 'var(--sol-text)',
                transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
                transition: 'transform 200ms cubic-bezier(0.2, 0, 0, 1), color 120ms',
              }}
            />
          </button>
          <button
            type="button"
            aria-label="Remove worktree (return to primary)"
            title="Remove worktree (return to primary)"
            className="flex items-center justify-center shrink-0 w-[18px] h-[18px] rounded-sm"
            style={{ color: 'var(--sol-text)', transition: 'color 120ms, background-color 120ms' }}
            onClick={() => { onSelect(null); onOpenChange(false) }}
            onMouseEnter={e => { e.currentTarget.style.color = 'var(--sol-accent)'; e.currentTarget.style.backgroundColor = 'var(--sol-hover-bg)' }}
            onMouseLeave={e => { e.currentTarget.style.color = 'var(--sol-text)'; e.currentTarget.style.backgroundColor = '' }}
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* Inline worktree list — the full git-sourced list, shown while OPEN. Selecting a
          row binds it (primary → null) and closes; the active row (canonical `current`)
          carries the `Check`, so a stale selection marks primary just like the indicator. */}
      {open && (
        <div role="listbox" aria-label="Worktrees" className="flex flex-col py-1 max-h-[min(320px,50vh)] overflow-y-auto">
          {worktrees.map((wt) => {
            const isActive = wt === current
            return (
              <button
                key={wt.id}
                type="button"
                role="option"
                aria-selected={isActive}
                data-worktree-id={wt.id}
                onClick={() => { onSelect(wt.isPrimary ? null : wt.id); onOpenChange(false) }}
                className="flex items-center gap-1.5 h-[24px] mx-1 px-1.5 rounded-sm text-ui-md cursor-pointer text-left"
                style={{ color: 'var(--sol-text)', transition: 'background-color 120ms' }}
                onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--sol-hover-bg)')}
                onMouseLeave={e => (e.currentTarget.style.backgroundColor = '')}
                title={wt.name}
              >
                <GitBranch size={11} className="shrink-0 opacity-60" />
                <span className="truncate flex-1" style={{ fontFamily: 'var(--font-mono)', letterSpacing: '-0.01em' }}>
                  {wt.branch}
                </span>
                {wt.isPrimary && (
                  <span
                    className="text-ui-2xs uppercase tracking-wider px-1 rounded shrink-0"
                    style={{ color: 'var(--sol-text-faint)', border: '1px solid var(--sol-border)', background: 'var(--sol-subtle-bg)' }}
                  >
                    primary
                  </span>
                )}
                <WorktreeMeta wt={wt} sessions={sessions} />
                <Check size={12} className="shrink-0" style={{ opacity: isActive ? 1 : 0 }} />
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
