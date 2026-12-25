import { Bot } from 'lucide-react'
import { FoldedRow, type RowProps } from './NoticeText'

export function AgentText({ from, ...row }: { from: string } & Omit<RowProps, 'kind' | 'isError'>) {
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
