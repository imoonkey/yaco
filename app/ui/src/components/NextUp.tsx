import { useState, type PointerEvent } from 'react'
import { ArrowRight } from 'lucide-react'
import { badgeColorVar, tierColor } from '../lib/attentionColors'
import { identityKey, noticeDisplay, stateLabel } from '../lib/attentionContent'
import { isAbout, type AttentionItem, type AttentionTarget } from '../hooks/useAttention'

interface Next { item: AttentionItem; more: number }

/** The click of a touch comes after the finger has left. */
const TOUCH_RELEASE_MS = 350

/** The first of "Needs you" that is not on the screen: what it asks, and the way to it. */
export function NextUp({ waiting, viewed, onOpen }: {
  waiting: AttentionItem[]
  viewed: AttentionTarget | null
  onOpen: (item: AttentionItem) => void
}) {
  const others = waiting.filter(item => !isAbout(item, viewed))
  const fresh: Next | null = others.length > 0 ? { item: others[0], more: others.length - 1 } : null
  // What a pointer or the focus is on stays as it is until they leave.
  const [held, setHeld] = useState<Next | null>(null)
  const hold = () => setHeld(current => current ?? fresh)
  const release = () => setHeld(null)
  const next = held ?? fresh
  if (!next) return <div className="next-up-place" />
  const label = stateLabel(next.item)
  const text = noticeDisplay(next.item) || label
  return (
    <div className="next-up-place">
      <button
        type="button"
        className="next-up"
        onPointerEnter={hold}
        onPointerLeave={(event: PointerEvent) => { if (event.pointerType === 'touch') setTimeout(release, TOUCH_RELEASE_MS); else release() }}
        onFocus={hold}
        onBlur={release}
        onMouseDown={event => event.preventDefault()} // The focus stays where the user types.
        onClick={() => onOpen(next.item)}
        title={text}
        aria-label={`Next: ${identityKey(next.item)}. ${label}`}
      >
        <span aria-hidden="true" className="w-2 h-2 shrink-0 rounded-full" style={{ background: badgeColorVar(tierColor(next.item.tier)) }} />
        <span className="shrink-0 max-w-[40%] truncate font-semibold" style={{ color: 'var(--sol-text-dark)' }}>{identityKey(next.item)}</span>
        <span className="min-w-0 flex-1 truncate text-left">{text}</span>
        {next.more > 0 && <span className="shrink-0 tabular-nums" style={{ color: 'var(--sol-text-faint)' }}>{next.more} more</span>}
        <ArrowRight size={13} aria-hidden="true" className="shrink-0" />
      </button>
    </div>
  )
}
