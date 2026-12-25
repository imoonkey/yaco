import { useCallback, useEffect, useState } from 'react'
import type { AttentionItem } from './useAttention'

const SHOWN_MS = 5000
const sameSubject = (a: AttentionItem, b: AttentionItem) => JSON.stringify(a.subject) === JSON.stringify(b.subject)

/** The notices that a phone shows now, the newest first. */
export function useNotices(enabled: boolean): {
  notices: AttentionItem[]
  /** False when the line would be below a dialog. */
  takeNotices: ((items: AttentionItem[]) => boolean) | undefined
  endNotices: () => void
} {
  const [notices, setNotices] = useState<AttentionItem[]>([])
  const endNotices = useCallback(() => setNotices([]), [])
  // Not the timer of a toast: that one stops while the last tap was at its place.
  useEffect(() => {
    if (notices.length === 0) return
    const timer = setTimeout(endNotices, SHOWN_MS)
    return () => clearTimeout(timer)
  }, [notices, endNotices])
  const take = useCallback((items: AttentionItem[]) => {
    if (document.querySelector('[role="dialog"][aria-modal="true"]')) return false
    setNotices(shown => [...items, ...shown.filter(old => !items.some(item => sameSubject(item, old)))])
    return true
  }, [])
  return { notices, takeNotices: enabled ? take : undefined, endNotices }
}
