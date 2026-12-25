import { Bot, GitBranch, Check, ChevronDown, X } from 'lucide-react'
import type { AgentSession } from '../types'
import type { WorktreeInfo } from '../hooks/useProjectWorktrees'

interface WorktreePickerProps {
  worktrees: WorktreeInfo[]
  activeWorktree: string | null
  sessions: AgentSession[] | null
  onSelect: (id: string | null) => void
  open: boolean
  onOpenChange: (open: boolean) => void
}

const ACCENT_BOX = 'mx-1 mt-1 rounded-md'
const ACCENT_BOX_STYLE: React.CSSProperties = {
  borderTop: '2px solid var(--sol-accent)',
  backgroundColor: 'color-mix(in srgb, var(--sol-accent) 3%, var(--sol-bg))',
}

/** A selection that is no longer registered reads as the primary checkout. */
// eslint-disable-next-line react-refresh/only-export-components
export function currentWorktreeEntry(
  worktrees: WorktreeInfo[], activeWorktree: string | null,
): WorktreeInfo | null {
  if (worktrees.length === 0) return null
  return worktrees.find(wt => wt.id === activeWorktree)
    ?? worktrees.find(wt => wt.isPrimary)
    ?? worktrees[0]
}

/** The primary checkout contains the worktree folder, so a path below it says nothing: it has
 * none. */
function sessionNamesIn(wt: WorktreeInfo, sessions: AgentSession[]): string[] {
  if (wt.isPrimary) return []
  return sessions
    .filter(s => s.sessionPath === wt.id || s.sessionPath?.startsWith(`${wt.id}/`))
    .map(s => s.name)
}

/** "merged" waits for the sessions: with an agent at work, a new worktree would look finished as
 * soon as main moves. */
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
          title="The main branch has all commits of this branch"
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
  if (worktrees.length === 0) return null

  const current = currentWorktreeEntry(worktrees, activeWorktree) ?? worktrees[0]
  const onPrimary = current.isPrimary

  if (!open && onPrimary) return null

  return (
    <div className={ACCENT_BOX} style={ACCENT_BOX_STYLE}>
      {/* Also shown while open: in search mode the header has no toggle, and this is the only
          way to close without a selection. */}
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
                color: open ? 'var(--sol-blue)' : 'var(--sol-text)',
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
            onMouseEnter={e => { e.currentTarget.style.color = 'var(--sol-blue)'; e.currentTarget.style.backgroundColor = 'var(--sol-hover-bg)' }}
            onMouseLeave={e => { e.currentTarget.style.color = 'var(--sol-text)'; e.currentTarget.style.backgroundColor = '' }}
          >
            <X size={12} />
          </button>
        </div>
      )}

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
