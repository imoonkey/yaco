import type { AttentionItem } from '../hooks/useAttention'

export function identityKey(item: AttentionItem): string {
  const s = item.subject
  if (s.kind === 'sessions') return `${s.sessions.length} ${s.sessions.length === 1 ? 'session' : 'sessions'} stopped`
  return s.kind === 'session' ? s.task ?? s.sessionName : s.taskId
}

/** The title of a task has the id, which the row shows already. */
export function stateLabel(item: AttentionItem): string {
  if (item.type === 'task_blocked') return 'Blocked'
  if (item.type === 'task_done') return 'Done'
  return item.title
}

export function noticeContent(item: AttentionItem): string {
  return item.message ?? ''
}

/** By code points, so that no character at the end is cut in two. Speech reads all of
 * `noticeContent`. */
const NOTICE_DISPLAY_MAX = 200
export function noticeDisplay(item: AttentionItem): string {
  const text = item.answer ?? noticeContent(item)
  const cps = [...text]
  if (cps.length <= NOTICE_DISPLAY_MAX) return text
  return `${cps.slice(0, NOTICE_DISPLAY_MAX).join('')}…`
}

export function alertParts(item: AttentionItem): { state: string; text: string } {
  const text = noticeDisplay(item)
  const isPlainTurn = item.title === 'Your turn' || item.title === 'Replied'
  return isPlainTurn ? { state: text ? '' : 'Your turn', text } : { state: stateLabel(item), text }
}

export function speechTextFor(items: AttentionItem[]): string {
  if (items.length === 0) return ''
  if (items.length === 1) {
    const item = items[0]
    return [stateLabel(item), noticeContent(item)].filter(Boolean).join('. ')
  }
  return `${items.length} agents need your attention`
}
