// A run of tool calls: one collapsed row, then its calls, then a call's input and
// result.
import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { toolGroupLabel, type ToolCall } from './transcript'

/** The open rows of a list, by call. It lives above the groups, because an older
 *  page can extend a group at its top, and the row the user reads must stay open. */
export interface Disclosures {
  open: ReadonlySet<string>
  set: (ids: string[], open: boolean) => void
}

const groupId = (call: ToolCall) => `group ${call.tool.key}`
const callId = (call: ToolCall) => `call ${call.tool.key}`

export function ToolGroup({ calls, disclosures }: { calls: ToolCall[]; disclosures: Disclosures }) {
  const failed = calls.filter(call => call.result?.isError).length
  const only = calls.length === 1 ? calls[0] : null
  return (
    <Disclosure
      testId="chat-tool-group"
      // A group of one opens straight to its call.
      ids={only ? [groupId(only), callId(only)] : calls.map(groupId)}
      disclosures={disclosures}
      label={(
        <>
          <span className="shrink-0">{toolGroupLabel(calls)}</span>
          {only && <Summary text={only.tool.summary} />}
          {failed > 0 && <span className="shrink-0" style={{ color: 'var(--sol-status-error)' }}>{failed} failed</span>}
        </>
      )}
    >
      {only
        ? <CallDetail call={only} />
        : calls.map(call => (
          <Disclosure
            key={call.tool.key}
            testId="chat-tool-call"
            ids={[callId(call)]}
            disclosures={disclosures}
            label={(
              <>
                <span className="shrink-0">{call.tool.name}</span>
                <Summary text={call.tool.summary} />
                {call.result?.isError && <span className="shrink-0" style={{ color: 'var(--sol-status-error)' }}>failed</span>}
              </>
            )}
          >
            <CallDetail call={call} />
          </Disclosure>
        ))}
    </Disclosure>
  )
}

function Summary({ text }: { text: string }) {
  return <span className="min-w-0 truncate text-ui-sm" style={{ color: 'var(--sol-text-faint)', fontFamily: 'var(--font-mono)' }}>{text}</span>
}

function Disclosure({ ids, disclosures, label, testId, children }: {
  ids: string[]; disclosures: Disclosures; label: ReactNode; testId: string; children: ReactNode
}) {
  const open = ids.some(id => disclosures.open.has(id))
  return (
    <div data-testid={testId} data-disclosure>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => disclosures.set(ids, !open)}
        className="chat-disclosure flex items-center gap-1.5 w-full text-left text-ui-md cursor-pointer rounded"
      >
        <ChevronRight
          size={12} aria-hidden="true" className="shrink-0"
          style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform var(--transition-fast)' }}
        />
        {label}
      </button>
      {open && <div className="pl-[18px]">{children}</div>}
    </div>
  )
}

function CallDetail({ call: { tool, result } }: { call: ToolCall }) {
  return (
    <div className="flex flex-col gap-1.5 pt-1 pb-2">
      {tool.input && <pre className="chat-tool-text" aria-label="Input">{tool.input}</pre>}
      {result
        ? <pre className="chat-tool-text" aria-label="Result" data-error={result.isError || undefined}>{result.text || '(no output)'}</pre>
        : <span className="text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>No result yet</span>}
    </div>
  )
}
