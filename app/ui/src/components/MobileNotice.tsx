import { useEffect } from 'react'
import type { AttentionItem } from '../hooks/useAttention'
import { badgeColorVar, tierColor } from '../lib/attentionColors'
import { alertParts, identityKey } from '../lib/attentionContent'

const SHOWN_MS = 5000

/** One line in the place that the pane gives it. */
export function MobileNotice({ items, onOpen, onOpenAll, onEnd }: {
  items: AttentionItem[]
  onOpen: (item: AttentionItem) => void
  onOpenAll: () => void
  onEnd: () => void
}) {
  // Its own timer: the one of a toast stops while the last tap was at its place.
  useEffect(() => {
    const timer = setTimeout(onEnd, SHOWN_MS)
    return () => clearTimeout(timer)
  }, [items, onEnd])

  const item = items[0]!
  const several = items.length > 1
  const { state, text } = alertParts(item)
  return (
    <div role="status" className="h-full">
      <button
        type="button"
        data-testid="mobile-notice"
        onClick={() => { onEnd(); if (several) onOpenAll(); else onOpen(item) }}
        className="w-full h-full flex items-center gap-1.5 px-2 rounded border border-[var(--sol-border)] text-ui-md cursor-pointer"
        style={{ backgroundColor: 'var(--sol-editor-bg)', color: 'var(--sol-text)' }}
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
