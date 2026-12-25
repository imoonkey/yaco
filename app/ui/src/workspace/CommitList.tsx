import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { Commit } from '../hooks/useApi'

/** The server gives no more. */
const MAX_COMMITS = 100

export function CommitList({ commits, chosen, onChoose }: {
  commits: Commit[]
  chosen: string | null
  onChoose: (hash: string | null) => void
}) {
  const [folded, setFolded] = useState<boolean | null>(null)
  if (commits.length === 0) return null
  const open = !(folded ?? commits.length === 1)
  const count = commits.length === 1 ? '1 commit' : commits.length < MAX_COMMITS ? `${commits.length} commits` : `Newest ${MAX_COMMITS} commits`
  return (
    <div className="mx-1 mb-1 pb-1" style={{ borderBottom: '1px solid var(--sol-border)' }}>
      <div className="flex items-center h-[22px] pointer-coarse:h-[var(--touch-row)] text-ui-sm" style={{ color: 'var(--sol-text)' }}>
        <button type="button" aria-expanded={open} onClick={() => setFolded(open)} className="flex flex-1 items-center gap-1 h-full px-1 min-w-0 cursor-pointer">
          <ChevronRight size={10} aria-hidden="true" className="shrink-0" style={{ transform: open ? 'rotate(90deg)' : undefined }} />
          {count}
        </button>
        {chosen && <button type="button" onClick={() => onChoose(null)} className="h-full px-1.5 cursor-pointer" style={{ color: 'var(--sol-blue)' }}>Show all</button>}
      </div>
      {open && (
        <div className="overflow-y-auto max-h-[77px] pointer-coarse:max-h-[calc(3.5*var(--touch-row))]" data-testid="commit-list">
          {commits.map(({ hash, subject }) => (
            <button key={hash} type="button" aria-pressed={hash === chosen} data-selected={hash === chosen || undefined} title={`${hash} ${subject}`}
              onClick={() => onChoose(hash === chosen ? null : hash)}
              className="list-row flex w-full items-center h-[22px] pointer-coarse:h-[var(--touch-row)] px-2 text-left text-ui-sm"
              style={{ color: hash === chosen ? 'var(--sol-text-dark)' : 'var(--sol-text)' }}
            >
              <span className="truncate">{subject || hash}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
