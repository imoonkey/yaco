import { useEffect, useState, type RefObject } from 'react'
import { TextQuote } from 'lucide-react'
import { focusComposer, setDraftAt } from './dictation'
import { quoteOf } from './quoteText'
import { getChatSession, joinDraft } from './sessionStore'

/** The user can still be on the way with the pointer. And a phone ends the selection at the start of
 * a tap, before the tap arrives. */
const SETTLE_MS = 300

interface Selected {
  text: string
  left: number
  top: number
}

/** The end of the selection, in the box of the chat. */
function readSelection(root: HTMLElement): Selected | null {
  const selection = window.getSelection()
  const scroller = root.querySelector('[data-testid="chat-scroller"]')
  if (!selection || selection.isCollapsed || !scroller?.contains(selection.anchorNode) || !scroller.contains(selection.focusNode)) return null
  const text = selection.toString()
  const end = [...selection.getRangeAt(0).getClientRects()].at(-1)
  const { top, bottom } = scroller.getBoundingClientRect()
  if (!text.trim() || !end || end.bottom < top || end.bottom > bottom) return null
  const box = root.getBoundingClientRect()
  return { text, left: end.right - box.left, top: end.bottom - box.top }
}

export function QuoteButton({ handle, rootRef }: { handle: string; rootRef: RefObject<HTMLElement | null> }) {
  const [selected, setSelected] = useState<Selected | null>(null)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = () => {
      clearTimeout(timer)
      timer = setTimeout(() => setSelected(rootRef.current && readSelection(rootRef.current)), SETTLE_MS)
    }
    const events = ['selectionchange', 'scroll'] as const
    for (const event of events) document.addEventListener(event, look, true)
    return () => {
      clearTimeout(timer)
      for (const event of events) document.removeEventListener(event, look, true)
    }
  }, [rootRef])
  if (!selected) return null
  const quote = () => {
    const draft = `${joinDraft(getChatSession(handle).draft, quoteOf(selected.text))}\n`
    setSelected(null)
    window.getSelection()?.removeAllRanges()
    setDraftAt(handle, draft, draft.length)
    focusComposer(handle)
  }
  return (
    <button
      type="button" onMouseDown={e => e.preventDefault()} onClick={quote}
      className="chat-pill chat-quote inline-flex items-center gap-1 rounded-full text-ui-md font-medium cursor-pointer"
      style={{ left: selected.left, top: selected.top }}
    >
      <TextQuote size={13} aria-hidden="true" /> Quote
    </button>
  )
}
