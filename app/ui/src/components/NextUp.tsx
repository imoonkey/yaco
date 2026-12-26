import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { ArrowRight } from 'lucide-react'
import { badgeColorVar, tierColor } from '../lib/attentionColors'
import { identityKey, noticeDisplay, stateLabel } from '../lib/attentionContent'
import { isDialogOpen } from '../lib/typing'
import { KEYS, withKeys } from '../lib/keys'
import { isAbout, type AttentionItem, type AttentionTarget } from '../hooks/useAttention'

interface Next { item: AttentionItem; more: number }

/** The click of a touch comes after the finger has left. */
const TOUCH_RELEASE_MS = 350

export function NextUp({ waiting, viewed, onOpen }: {
  waiting: AttentionItem[]
  viewed: AttentionTarget | null
  onOpen: (item: AttentionItem) => void
}) {
  const open = waiting.filter(item => (item.subject.kind !== 'task' || item.subject.sessionNames.length > 0) && !isAbout(item, viewed))
  // A blocked task can wait for days, and a click does not end that: the agents come first.
  const others = [...open.filter(item => item.subject.kind !== 'task'), ...open.filter(item => item.subject.kind === 'task')]
  const fresh: Next | null = others.length > 0 ? { item: others[0], more: others.length - 1 } : null
  // What a pointer or the focus is on stays as it is until they leave.
  const [held, setHeld] = useState<Next | null>(null)
  // Not the session that a click has opened, or the next click opens it again.
  const holds = (next: Next | null): next is Next => next !== null && !isAbout(next.item, viewed)
  const holders = useRef(new Set<'pointer' | 'focus'>())
  const touchEnd = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(touchEnd.current), [])
  const hold = (by: 'pointer' | 'focus') => {
    if (by === 'pointer') clearTimeout(touchEnd.current)
    holders.current.add(by)
    setHeld(current => (holds(current) ? current : fresh))
  }
  const release = (by: 'pointer' | 'focus') => {
    holders.current.delete(by)
    if (holders.current.size === 0) setHeld(null)
  }
  const next = holds(held) ? held : fresh
  const named = next?.item
  useEffect(() => {
    if (!named) return
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey || !event.ctrlKey || event.shiftKey || event.altKey || event.code !== 'Digit0') return
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat || isDialogOpen()) return
      setHeld(null)
      onOpen(named)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [named, onOpen])
  if (!next) return <div className="next-up-place" />
  const label = stateLabel(next.item)
  const text = noticeDisplay(next.item) || label
  return (
    <div className="next-up-place">
      <button
        type="button"
        className="next-up"
        onPointerEnter={() => hold('pointer')}
        onPointerLeave={(event: PointerEvent) => { if (event.pointerType === 'touch') touchEnd.current = setTimeout(() => release('pointer'), TOUCH_RELEASE_MS); else release('pointer') }}
        onFocus={() => hold('focus')}
        onBlur={() => release('focus')}
        onMouseDown={event => event.preventDefault()} // The focus stays where the user types.
        onPointerMove={() => hold('pointer')}
        onClick={event => {
          if (event.detail > 1) return // The second click of a double click is not for the next one.
          setHeld(null)
          onOpen(next.item)
        }}
        title={withKeys(text, KEYS.nextWaiting)}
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
