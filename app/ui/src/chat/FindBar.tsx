import { useLayoutEffect, useMemo, useState, type KeyboardEvent, type RefObject } from 'react'
import { ArrowDown, ArrowUp, LoaderCircle, X } from 'lucide-react'
import { isImeKey } from '../lib/typing'
import { findMessages, rangesIn } from './find'
import type { ChatItem } from './transcript'

const rowOf = (scroller: Element, key: string) => scroller.querySelector(`[data-block="${key}"]`)

interface Marks { all: Range[]; now: Range[] }
/** The names of the highlights are those of the page, and two chats can have their bar open. */
const bars = new Set<Marks>()
function paint(): void {
  for (const [name, part] of [['chat-find', 'all'], ['chat-find-now', 'now']] as const) {
    const highlight = new Highlight()
    for (const marks of bars) for (const range of marks[part]) highlight.add(range)
    CSS.highlights.set(name, highlight)
  }
}

/** `drawn` and `openRows` change with what is on the screen. `show` draws the rows around a message, and opens it when it is folded. */
export function FindBar({ scrollerRef, items, isWhole, drawn, openRows, show, onClose }: {
  scrollerRef: RefObject<HTMLElement | null>
  items: ChatItem[]
  isWhole: boolean
  drawn: object
  openRows: ReadonlySet<string>
  show: (key: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState<string | null>(null)
  const found = useMemo(() => findMessages(items, query, isWhole), [items, query, isWhole])
  // The messages that come in do not move the choice.
  const at = chosen === null ? -1 : found.indexOf(chosen)

  const go = (key: string | undefined) => {
    if (key === undefined) return
    setChosen(key)
    const scroller = scrollerRef.current!
    const isSeen = (range: Range | undefined) => {
      const [box, view] = [range?.getBoundingClientRect(), scroller.getBoundingClientRect()]
      const cut = range?.startContainer.parentElement?.closest('.truncate')?.getBoundingClientRect()
      return box !== undefined && box.height > 0 && (!cut || box.right <= cut.right + 1) && box.top >= view.top && box.bottom <= view.bottom
    }
    const first = () => { const row = rowOf(scroller, key); return row ? rangesIn(row, query)[0] : undefined }
    if (isSeen(first())) return
    show(key)
    const place = first() ?? rowOf(scroller, key)
    if (place && !isSeen(first())) scroller.scrollTop += place.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientHeight / 3
  }
  /** From the end: the newest is the one that the user most likely means. */
  const onType = (text: string) => {
    setQuery(text)
    setChosen(null)
  }
  const goOlder = () => go(at === -1 ? found.at(-1) : found[at - 1] ?? found.at(-1))
  const goNewer = () => go(at === -1 ? found[0] : found[at + 1] ?? found[0])

  useLayoutEffect(() => {
    if (!('highlights' in CSS)) return
    const scroller = scrollerRef.current!
    const marks: Marks = { all: [], now: [] }
    const keys = new Set(found)
    for (const row of query.trim() ? scroller.querySelectorAll<HTMLElement>('[data-block]') : []) {
      const key = row.dataset.block!
      if (keys.has(key)) for (const range of rangesIn(row, query)) marks[key === chosen ? 'now' : 'all'].push(range)
    }
    bars.add(marks)
    paint()
    return () => {
      bars.delete(marks)
      paint()
    }
  }, [scrollerRef, query, found, chosen, drawn, openRows])

  const onKeyDown = (e: KeyboardEvent) => {
    if (isImeKey(e.nativeEvent)) return
    if (e.key === 'Escape') onClose()
    else if (e.key === 'Enter') (e.shiftKey ? goNewer : goOlder)()
    else if (e.key === 'ArrowUp') goOlder()
    else if (e.key === 'ArrowDown') goNewer()
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  const isEmpty = found.length === 0
  return (
    <div role="search" aria-label="Find in this chat" className="chat-find" onKeyDown={onKeyDown}>
      <input autoFocus value={query} onChange={e => onType(e.target.value)} placeholder="Find in this chat" aria-label="Find in this chat" className="min-w-0 flex-1 bg-transparent px-1 text-ui-md outline-none" />
      <span role="status" className="shrink-0 flex items-center gap-1 text-ui-sm tabular-nums">
        {!isWhole && <LoaderCircle size={12} className="animate-spin" role="img" aria-label="Loading older messages" />}
        {query.trim() && (at === -1 ? `${found.length}` : `${at + 1} of ${found.length}`)}
      </span>
      <button type="button" aria-label="Older match" title="Older match (Enter)" disabled={isEmpty} onClick={goOlder} className="chat-prompt-step"><ArrowUp size={15} aria-hidden="true" /></button>
      <button type="button" aria-label="Newer match" title="Newer match (Shift+Enter)" disabled={isEmpty} onClick={goNewer} className="chat-prompt-step"><ArrowDown size={15} aria-hidden="true" /></button>
      <button type="button" aria-label="Close find" title="Close (Esc)" onClick={onClose} className="chat-prompt-step"><X size={15} aria-hidden="true" /></button>
    </div>
  )
}
