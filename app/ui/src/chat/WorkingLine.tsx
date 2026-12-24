// The last row of the messages while the agent works: how long, and the newest call that
// runs. The time comes first, so that a phone cuts the detail.
import { useEffect, useState } from 'react'
import { formatClock, type RunningTool } from './live'

export interface Work {
  /** When the open turn began; null while none is known. */
  turnStart: string | null
  /** For a session whose hooks name no turn. Absent while the page is not current. */
  statusStart?: string
  tools: RunningTool[]
}

export function WorkingLine({ turnStart, statusStart, tools }: Work) {
  // The end of a turn is read before the status says it: the clock must not jump then.
  const [lastStart, setLastStart] = useState(turnStart)
  if (turnStart !== null && turnStart !== lastStart) setLastStart(turnStart)
  const since = lastStart ?? statusStart
  const newest = tools.at(-1)
  return (
    <>
      <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full shrink-0 status-pulse" style={{ backgroundColor: 'var(--sol-status-active)' }} />
      <span className="shrink-0" style={{ color: 'var(--sol-text)' }}>Working{since === undefined ? '…' : <Clock since={since} />}</span>
      {newest && (
        <span data-testid="chat-running" title={newest.detail || newest.tool} className="min-w-0 truncate" style={{ color: 'var(--sol-text)' }}>
          · {newest.detail || newest.tool}
        </span>
      )}
      {tools.length > 1 && <span className="shrink-0" style={{ color: 'var(--sol-text)' }}>+{tools.length - 1}</span>}
    </>
  )
}

/** Hidden from a screen reader: the row is a live region, and would be read each second. */
export function Clock({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <span aria-hidden="true" data-testid="chat-clock" className="tabular-nums"> {formatClock(now - Date.parse(since))}</span>
}
