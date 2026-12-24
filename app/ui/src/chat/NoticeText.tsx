// A line beside the conversation. A long one, such as a background command that the
// agent quotes whole, is closed to one row.
import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

const ONE_ROW_CHARS = 160

/** What a notice says after the command that it quotes: `completed (exit code 0)`. */
function outcomeOf(text: string): string {
  const outcome = text.slice(text.lastIndexOf('" ') + 1).trim()
  return outcome.length <= 40 && !outcome.includes('\n') ? outcome : ''
}

interface RowProps {
  /** Of the disclosure. */
  id: string
  kind: string
  text: string
  open: boolean
  onToggle: (ids: string[], open: boolean) => void
}

/** `lead` is before the text and `tail` after its first line; both stay when it is closed. */
export function FoldedRow({ id, kind, text, open, onToggle, lead, tail }: RowProps & { lead?: ReactNode; tail?: ReactNode }) {
  // By the text alone, so that the first layout is the final one.
  if (text.length <= ONE_ROW_CHARS && !text.includes('\n')) {
    return <div className="chat-notice" data-chat-kind={kind}>{lead}{text}</div>
  }
  return (
    <div className="chat-notice" data-chat-kind={kind} data-disclosure>
      <button type="button" aria-expanded={open} onClick={() => onToggle([id], !open)} className="chat-disclosure flex items-center gap-1.5 w-full text-left cursor-pointer rounded">
        <ChevronRight
          size={12} aria-hidden="true" className="shrink-0"
          style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform var(--transition-fast)' }}
        />
        <span className="min-w-0 truncate">{lead}{text.split('\n')[0]}</span>{' '}
        <span className="shrink-0">{tail}</span>
      </button>
      {open && <div className="pl-[18px]">{text}</div>}
    </div>
  )
}

export const NoticeText = (props: RowProps) => <FoldedRow {...props} tail={outcomeOf(props.text)} />
