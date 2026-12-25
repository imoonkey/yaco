import { Bot } from 'lucide-react'
import { FoldedRow } from './NoticeText'

export function AgentText({ from, ...row }: {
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
