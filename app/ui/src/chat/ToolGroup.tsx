// A run of tool calls: one collapsed row, then its calls, then a call's input and
// result.
import { memo, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { toolGroupLabel, type ToolCall } from './transcript'

export const ToolGroup = memo(function ToolGroup({ calls }: { calls: ToolCall[] }) {
  const failed = calls.filter(call => call.result?.isError).length
  const only = calls.length === 1 ? calls[0] : null
  return (
    <Disclosure
      testId="chat-tool-group"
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
})

function Summary({ text }: { text: string }) {
  return <span className="min-w-0 truncate text-ui-sm" style={{ color: 'var(--sol-text-faint)', fontFamily: 'var(--font-mono)' }}>{text}</span>
}

function Disclosure({ label, testId, children }: { label: ReactNode; testId: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div data-testid={testId} data-disclosure>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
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
