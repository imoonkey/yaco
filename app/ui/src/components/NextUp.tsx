import { ArrowRight } from 'lucide-react'
import { badgeColorVar, tierColor } from '../lib/attentionColors'
import { identityKey, noticeDisplay, stateLabel } from '../lib/attentionContent'
import { isAbout, type AttentionItem, type AttentionTarget } from '../hooks/useAttention'

/** The one that waits longest, except the session on the screen: what it asks, and the way to it. */
export function NextUp({ waiting, viewed, onOpen }: {
  waiting: AttentionItem[]
  viewed: AttentionTarget | null
  onOpen: (item: AttentionItem) => void
}) {
  const others = waiting.filter(item => !isAbout(item, viewed)).sort((a, b) => a.tsMs - b.tsMs)
  const next = others[0]
  if (!next) return <div className="next-up" data-empty>{waiting.length > 0 ? 'No other session waits for you' : 'No session waits for you'}</div>
  const label = stateLabel(next)
  const notice = noticeDisplay(next)
  return (
    <button type="button" className="next-up" onClick={() => onOpen(next)} title={notice || label} aria-label={`Next: ${identityKey(next)}. ${label}`}>
      <span aria-hidden="true" className="w-2 h-2 shrink-0 rounded-full" style={{ background: badgeColorVar(tierColor(next.tier)) }} />
      <span className="shrink-0 max-w-[40%] truncate font-semibold" style={{ color: 'var(--sol-text-dark)' }}>{identityKey(next)}</span>
      <span className="min-w-0 flex-1 truncate text-left">{notice || label}</span>
      {others.length > 1 && <span className="shrink-0 tabular-nums" style={{ color: 'var(--sol-text-faint)' }}>{others.length - 1} more</span>}
      <ArrowRight size={13} aria-hidden="true" className="shrink-0" />
    </button>
  )
}
