// The bubble of a user message. A long one is clipped, with a button for the rest.
import { memo } from 'react'

const FOLD_CHARS = 600
const FOLD_LINES = 8

/** By the text alone, so that the first layout is the final one. */
const isLong = (text: string): boolean => text.length > FOLD_CHARS || text.split('\n').length > FOLD_LINES

export const UserText = memo(function UserText({ id, text, open, onToggle, dimmed = false }: {
  /** Of the disclosure. */
  id: string
  text: string
  open: boolean
  onToggle: (ids: string[], open: boolean) => void
  dimmed?: boolean
}) {
  const long = isLong(text)
  return (
    <div className="flex flex-col items-end" data-disclosure>
      <div className="chat-bubble" data-chat-kind={dimmed ? undefined : 'user'} style={dimmed ? { opacity: 0.6 } : undefined}>
        <div className={long && !open ? 'chat-fold' : undefined}>{text}</div>
      </div>
      {long && (
        <button type="button" aria-expanded={open} onClick={() => onToggle([id], !open)} className="chat-fold-button text-ui-md cursor-pointer">
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  )
})
