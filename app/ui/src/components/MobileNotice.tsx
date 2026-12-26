import { useRef } from 'react'
import type { AttentionItem } from '../hooks/useAttention'
import { badgeColorVar, tierColor } from '../lib/attentionColors'
import { alertParts, identityKey } from '../lib/attentionContent'
import { useArmed } from './useArmed'

/** One line in the place that the pane gives it. A tap in its first moment was for what
 * is below it. Key it by its items: others under the finger are a new line. */
export function MobileNotice({ items, onOpen, onOpenAll, onEnd }: {
  items: AttentionItem[]
  onOpen: (item: AttentionItem) => void
  onOpenAll: () => void
  onEnd: () => void
}) {
  const lineRef = useRef<HTMLButtonElement>(null)
  const armed = useArmed(lineRef)
  const item = items[0]!
  const several = items.length > 1
  const { state, text } = alertParts(item)
  return (
    <div role="status" className="h-full">
      <button
        ref={lineRef}
        type="button"
        data-testid="mobile-notice"
        onClick={() => { onEnd(); if (several) onOpenAll(); else onOpen(item) }}
        className="w-full h-full flex items-center gap-1.5 px-2 rounded border border-[var(--sol-border)] text-ui-md cursor-pointer"
        style={{ backgroundColor: 'var(--sol-editor-bg)', color: 'var(--sol-text)', pointerEvents: armed ? 'auto' : 'none' }}
      >
        <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: badgeColorVar(tierColor(item.tier)) }} />
        <span className="shrink-0 max-w-[50%] truncate font-semibold" style={{ color: 'var(--sol-text-dark)' }}>
          {several ? `${items.length} agents need you` : identityKey(item)}
        </span>
        <span className="min-w-0 truncate">
          {several ? items.map(identityKey).join(', ') : [state, text].filter(Boolean).join(': ')}
        </span>
      </button>
    </div>
  )
}
