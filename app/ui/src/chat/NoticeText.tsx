import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

const ONE_ROW_CHARS = 160

function outcomeOf(text: string): string {
  const outcome = text.slice(text.lastIndexOf('" ') + 1).trim()
  return outcome.length <= 40 && !outcome.includes('\n') ? outcome : ''
}

export interface RowProps {
  id: string
  kind: string
  text: string
  isError?: boolean
  open: boolean
  onToggle: (ids: string[], open: boolean) => void
}

interface FoldedRowProps extends RowProps {
  lead?: ReactNode
  tail?: ReactNode
  /** The words of a `lead` with a button of its own: that one cannot be inside the button of the row, so it lies above it. */
  leadName?: string
}

export function FoldedRow({ id, kind, text, isError, open, onToggle, lead, tail, leadName }: FoldedRowProps) {
  // By the text alone, so that the first layout is the final one.
  if (text.length <= ONE_ROW_CHARS && !text.includes('\n')) {
    return <div className="chat-notice" data-chat-kind={kind} data-error={isError || undefined}>{lead}{text}</div>
  }
  const firstLine = text.split('\n')[0]
  const toggle = { type: 'button', 'aria-expanded': open, onClick: () => onToggle([id], !open) } as const
  const row = 'chat-disclosure flex items-center gap-1.5 w-full text-left rounded'
  const content = (
    <>
      <ChevronRight
        size={12} aria-hidden="true" className="shrink-0"
        style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform var(--transition-fast)' }}
      />
      <span className="min-w-0 truncate">{lead}{firstLine}</span>{' '}
      <span className="shrink-0">{tail}</span>
    </>
  )
  return (
    <div className="chat-notice" data-chat-kind={kind} data-error={isError || undefined} data-disclosure>
      {leadName === undefined
        ? <button {...toggle} className={`${row} cursor-pointer`}>{content}</button>
        : (
          <div className={`${row} relative`}>
            <button {...toggle} aria-label={`${leadName} ${firstLine}`} className="absolute inset-0 cursor-pointer" />
            {content}
          </div>
        )}
      {open && <div className="pl-[18px]">{text}</div>}
    </div>
  )
}

export const NoticeText = (props: RowProps) => <FoldedRow {...props} tail={outcomeOf(props.text)} />
