import { Bot } from 'lucide-react'
import { FoldedRow, type RowProps } from './NoticeText'

export function AgentText({ from, onOpenPeer, ...row }: {
  from: string
  /** Absent when that session does not live. */
  onOpenPeer?: () => void
} & Omit<RowProps, 'kind' | 'isError'>) {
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
