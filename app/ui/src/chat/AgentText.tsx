import { Bot } from 'lucide-react'
import { FoldedRow } from './NoticeText'

export function AgentText({ from, onOpenPeer, ...row }: {
  id: string
  from: string
  /** Absent when that session does not live. */
  onOpenPeer?: () => void
  text: string
  open: boolean
  onToggle: (ids: string[], open: boolean) => void
}) {
  return (
    <FoldedRow
      {...row} kind="agent" leadName={onOpenPeer && from}
      lead={(
        <>
          <Bot size={12} role="img" aria-label="Message from" className="inline align-[-2px]" />{' '}
          {onOpenPeer
            ? <button type="button" title="Open this session" aria-label={`Open session ${from}`} onClick={onOpenPeer} className="chat-peer font-semibold cursor-pointer">{from}</button>
            : <b className="font-semibold" style={{ color: 'var(--sol-text)' }}>{from}</b>}{' '}
        </>
      )}
    />
  )
}
