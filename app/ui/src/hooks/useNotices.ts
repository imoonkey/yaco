import { useCallback, useState } from 'react'
import type { AttentionItem } from './useAttention'

const SHOWN_MS = 5000
const subjectKey = ({ subject }: AttentionItem) => JSON.stringify({ ...subject, task: undefined })
const sameSubject = (a: AttentionItem, b: AttentionItem) => subjectKey(a) === subjectKey(b)

/** The notices that a phone shows now, the newest first. */
export function useNotices(enabled: boolean): {
  notices: AttentionItem[]
  /** False when the line would be below a dialog or a toast. */
  takeNotices: ((items: AttentionItem[]) => boolean) | undefined
  endNotices: () => void
} {
  const [notices, setNotices] = useState<AttentionItem[]>([])
  const endNotices = useCallback(() => setNotices([]), [])
  const take = useCallback((items: AttentionItem[]) => {
    if (document.querySelector('[role="dialog"][aria-modal="true"], [data-sonner-toast][data-y-position="bottom"]')) return false
    setNotices(shown => [...items, ...shown.filter(old => !items.some(item => sameSubject(item, old)))])
    // Not the timer of a toast: that one stops while the last tap was at its place.
    setTimeout(() => setNotices(shown => shown.filter(item => !items.includes(item))), SHOWN_MS)
    return true
  }, [])
  return { notices, takeNotices: enabled ? take : undefined, endNotices }
}
