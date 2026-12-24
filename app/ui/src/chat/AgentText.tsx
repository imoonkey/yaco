// A message of another agent: one row with the name of its session, and no bubble, so that
// the messages of the user stand out.
import { Bot } from 'lucide-react'
import { FoldedRow } from './NoticeText'

export function AgentText({ from, ...row }: {
  /** Of the disclosure. */
  id: string
  from: string
  text: string
  open: boolean
  onToggle: (ids: string[], open: boolean) => void
}) {
  return (
    <FoldedRow
      {...row} kind="agent"
      lead={(
        <>
          <Bot size={12} role="img" aria-label="Message from" className="inline align-[-2px]" />{' '}
          <b className="font-semibold" style={{ color: 'var(--sol-text)' }}>{from}</b>{' '}
        </>
      )}
    />
  )
}
