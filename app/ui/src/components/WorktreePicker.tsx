import { useNewWorktree, worktreeSlug } from '../hooks/useNewWorktree'
import { ProviderIcon } from './SessionIcons'
import { agentProviders, getProviderUi } from '../lib/providerUi'
import { Bot, GitBranch, Check, ChevronDown, Plus, X } from 'lucide-react'
import type { AgentSession } from '../types'
import type { WorktreeInfo } from '../hooks/useProjectWorktrees'

interface WorktreePickerProps {
  projectName: string
  worktrees: WorktreeInfo[]
  activeWorktree: string | null
  sessions: AgentSession[] | null
  onSelect: (id: string | null) => void
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Starts an agent in the selected worktree. */
  onStart: (provider: string) => void
}

const ACCENT_BOX = 'mx-1 mt-1 rounded-md min-h-0 flex flex-col'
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

/** With an agent at work, a new worktree would look finished as soon as main moves. */
const isMerged = (wt: WorktreeInfo, sessions: AgentSession[] | null) =>
  sessions !== null && !wt.isPrimary && !wt.rebasing && wt.ahead === 0 && wt.behind > 0 && sessionNamesIn(wt, sessions).length === 0

/** The primary one, then those with an agent, then what is not merged. */
function inOrderOfUse(worktrees: WorktreeInfo[], sessions: AgentSession[] | null): WorktreeInfo[] {
  const rank = (wt: WorktreeInfo) => {
    if (wt.isPrimary) return 0
    if (sessionNamesIn(wt, sessions ?? []).length > 0) return 1
    return isMerged(wt, sessions) ? 3 : 2
  }
  return worktrees.map(wt => ({ wt, rank: rank(wt) })).sort((a, b) => a.rank - b.rank).map(({ wt }) => wt)
}

/** Most branches begin with it, and a narrow sidebar has room for about twelve letters. */
const shortBranch = (branch: string) => branch.replace(/^task\//, '')

/** The exact name first, then the typed text in a name, then its slug: a branch that yaco did not
 * make can have a name that is not a slug. */
function found(worktrees: WorktreeInfo[], typed: string): WorktreeInfo[] {
  const text = typed.trim().toLowerCase()
  if (!text) return worktrees
  const rank = (wt: WorktreeInfo) => {
    const names = [wt.branch, wt.name].map(name => name.toLowerCase())
    if (names.includes(text)) return 0
    if (names.includes(`task/${text}`)) return 1
    if (names.some(name => name.includes(text))) return 2
    return names.some(name => worktreeSlug(name).includes(worktreeSlug(text))) ? 3 : 4
  }
  return [0, 1, 2, 3].flatMap(wantedRank => worktrees.filter(wt => rank(wt) === wantedRank))
}

/** A rebase shows alone, so that a narrow sidebar has room for the name. */
function WorktreeMeta({ wt, sessions }: { wt: WorktreeInfo; sessions: AgentSession[] | null }) {
  const names = sessionNamesIn(wt, sessions ?? [])
  if (wt.rebasing) {
    return (
      <span className="text-ui-2xs shrink-0" style={{ color: 'var(--sol-status-error)' }} title="A rebase is not complete here: solve its conflicts and continue it, or abort it">
        rebasing
      </span>
    )
  }
  const merged = isMerged(wt, sessions)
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
          title={`The main branch has all commits of this branch, and ${wt.behind} more`}
        >
          merged
        </span>
      )}
      {!merged && (wt.ahead > 0 || wt.behind > 0) && (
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

export function WorktreePicker({ projectName, worktrees, activeWorktree, sessions, onSelect, open, onOpenChange, onStart }: WorktreePickerProps) {
  const { name, error, isCreating, setName, create } = useNewWorktree({
    project: projectName, worktrees, activeWorktree, open,
    onMade: (id) => { onSelect(id); onOpenChange(false) },
  })

  if (worktrees.length === 0) return null

  const current = currentWorktreeEntry(worktrees, activeWorktree) ?? worktrees[0]
  const onPrimary = current.isPrimary
  const branches = new Set(worktrees.map(wt => wt.branch))
  const labelOf = ({ branch }: WorktreeInfo) => branches.has(shortBranch(branch)) ? branch : shortBranch(branch)
  const rows = open ? found(inOrderOfUse(worktrees, sessions), name) : []
  // Enter takes the first match, as in the file search. With none it makes a new worktree.
  const match = name.trim() && !isCreating ? rows[0] : undefined
  const select = (wt: WorktreeInfo) => { setName(''); onSelect(wt.isPrimary ? null : wt.id); onOpenChange(false) }

  if (!open && onPrimary) return null

  return (
    <div className={ACCENT_BOX} style={ACCENT_BOX_STYLE}>
      {/* Also shown while open: in search mode the header has no toggle, and this is the only
          way to close without a selection. */}
      {!onPrimary && (
        <div className="flex shrink-0 items-center h-[24px] mx-1 my-1 gap-1">
          <button
            type="button"
            aria-label={`Worktree: ${current.branch}`}
            title={current.branch}
            aria-expanded={open}
            className="flex flex-1 min-w-0 items-center h-full cursor-pointer rounded-sm px-1 gap-1.5"
            style={{ transition: 'background-color 120ms' }}
            onClick={() => onOpenChange(!open)}
            onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--sol-hover-bg)')}
            onMouseLeave={e => (e.currentTarget.style.backgroundColor = '')}
          >
            <GitBranch size={11} className="shrink-0" style={{ color: 'var(--sol-text)' }} />
            <span
              className="flex-1 text-ui-md truncate font-medium text-left"
              style={{ color: 'var(--sol-text-dark)', fontFamily: 'var(--font-mono)', letterSpacing: '-0.01em' }}
            >{labelOf(current)}</span>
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
          {agentProviders.map(provider => (
            <button
              key={provider}
              type="button"
              aria-label={`New ${getProviderUi(provider).label} in this worktree`}
              title={`New ${getProviderUi(provider).label} in this worktree`}
              className="section-header-icon-btn shrink-0"
              onClick={() => onStart(provider)}
            >
              <ProviderIcon provider={provider} className="" />
            </button>
          ))}
          <button
            type="button"
            aria-label="Back to the main folder"
            title="Back to the main folder"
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
        <form onSubmit={e => { e.preventDefault(); if (match) select(match); else create() }} className="flex shrink-0 items-center gap-1.5 h-[24px] pointer-coarse:h-[var(--touch-row)] mx-1 mt-1 px-1.5 text-ui-md">
          <Plus size={11} className="shrink-0 opacity-60" />
          <input
            aria-label="Find a worktree, or name a new one"
            placeholder="Find or create"
            value={name}
            readOnly={isCreating}
            onChange={e => setName(e.target.value)}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="go"
            className="flex-1 min-w-0 bg-transparent outline-none"
            style={{ color: 'var(--sol-text-dark)', fontFamily: 'var(--font-mono)', letterSpacing: '-0.01em' }}
          />
          {name.trim() && (
            <button
              type="button"
              onClick={create}
              disabled={isCreating}
              className="shrink-0 px-1.5 pointer-coarse:h-full pointer-coarse:px-3 rounded-sm text-ui-sm cursor-pointer disabled:cursor-default disabled:opacity-60 hover:bg-sol-hover-bg"
              style={{ border: '1px solid var(--sol-border)', color: 'var(--sol-text)' }}
            >
              {isCreating ? 'Creating…' : 'Create'}
            </button>
          )}
        </form>
      )}
      {open && error && (
        <div role="alert" className="mx-2.5 mb-1 shrink-0 max-h-[96px] overflow-y-auto text-ui-sm whitespace-pre-wrap" style={{ color: 'var(--sol-status-error)', overflowWrap: 'anywhere' }}>
          {error}
        </div>
      )}
      {open && (
        <div role="listbox" aria-label="Worktrees" className="flex flex-col min-h-0 py-1 max-h-[min(320px,50vh)] overflow-y-auto">
          {rows.map((wt) => {
            const isActive = wt === current
            return (
              <button
                key={wt.id}
                type="button"
                role="option"
                aria-selected={isActive}
                data-worktree-id={wt.id}
                data-match={wt === match || undefined}
                onClick={() => select(wt)}
                className="flex shrink-0 items-center gap-1.5 h-[24px] mx-1 px-1.5 rounded-sm text-ui-md cursor-pointer text-left data-match:bg-sol-hover-bg"
                style={{ color: 'var(--sol-text)', transition: 'background-color 120ms' }}
                onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--sol-hover-bg)')}
                onMouseLeave={e => (e.currentTarget.style.backgroundColor = '')}
                title={wt.branch}
              >
                <GitBranch size={11} className="shrink-0 opacity-60" />
                <span className="truncate flex-1" style={{ fontFamily: 'var(--font-mono)', letterSpacing: '-0.01em' }}>
                  {labelOf(wt)}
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
