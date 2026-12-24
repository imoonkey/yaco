// The subagents that the agent started one after another: a row for each. A row opens the
// transcript of its subagent.
import { useRef } from 'react'
import { Ban, Check, ChevronRight, Minus, X } from 'lucide-react'
import { formatDuration } from './duration'
import { refOf, SUBAGENT_STATE_TEXT, type Subagent, type SubagentState } from './subagents'
import { useSubagentSteps } from './useSubagentSteps'
import type { SubagentItem } from './transcript'
import { Clock } from './WorkingLine'

/** What the rows need, for the whole list. Must be stable. */
export interface SubagentRows {
  /** The name of the session. */
  handle: string
  agents: ReadonlyMap<string, Subagent>
  /** The rows are on the screen, so their last steps are wanted. */
  active: boolean
  onOpen: (id: string) => void
}

const ICONS = { done: Check, failed: X, stopped: Ban, unknown: Minus }

export function SubagentIcon({ state }: { state: SubagentState }) {
  if (state === 'running') {
    return <span aria-hidden="true" className="w-1.5 h-1.5 mx-[3px] rounded-full shrink-0 status-pulse" style={{ backgroundColor: 'var(--sol-status-active)' }} />
  }
  const Icon = ICONS[state]
  const color = { done: 'var(--sol-green)', failed: 'var(--sol-status-error)', stopped: 'var(--sol-status-warning)', unknown: 'var(--sol-text-faint)' }[state]
  return <Icon size={12} aria-hidden="true" className="shrink-0" style={{ color }} />
}

/** The state in words, but for the usual ones, and the time. */
export function SubagentFacts({ agent: { state, startedAt, durationMs } }: { agent: Subagent }) {
  return (
    <span className="shrink-0 text-ui-sm" style={{ color: state === 'failed' ? 'var(--sol-status-error)' : 'var(--sol-text)' }}>
      {state !== 'running' && state !== 'done' && SUBAGENT_STATE_TEXT[state]}
      {state === 'running' && startedAt && <Clock since={startedAt} />}
      {(state === 'done' || state === 'failed' || state === 'stopped') && durationMs !== undefined && ` ${formatDuration(durationMs)}`}
    </span>
  )
}

export function SubagentGroup({ items, rows: { handle, agents, active, onOpen } }: { items: SubagentItem[]; rows: SubagentRows }) {
  const list = useRef<HTMLDivElement>(null)
  const shown = items.map(({ callId }) => agents.get(callId)!)
  const working = shown.filter(({ state }) => state === 'running').map(refOf)
  const steps = useSubagentSteps(handle, active ? working : [], list)
  return (
    <div ref={list} role="group" aria-label="Subagents" data-testid="chat-subagents" className="chat-subagents">
      {shown.map((agent) => {
        const step = agent.state === 'running' ? steps[refOf(agent)] : undefined
        return (
          <button
            key={agent.callId} type="button" onClick={() => onOpen(refOf(agent))}
            aria-label={`Subagent ${agent.name}, ${SUBAGENT_STATE_TEXT[agent.state]}`}
            aria-description={[agent.role, step, agent.durationMs !== undefined && formatDuration(agent.durationMs)].filter(Boolean).join(', ')}
            className="chat-subagent flex items-center gap-2 w-full px-2.5 text-left text-ui-md cursor-pointer"
          >
            <SubagentIcon state={agent.state} />
            <span className="flex-1 min-w-0 flex flex-col">
              <span className="flex items-baseline gap-2 min-w-0">
                <span className="min-w-0 truncate" style={{ color: 'var(--sol-text-dark)' }}>{agent.name}</span>
                {agent.role && <span className="max-w-[40%] shrink-0 truncate text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>{agent.role}</span>}
              </span>
              {step && (
                <span data-testid="chat-subagent-step" className="truncate text-ui-sm" style={{ color: 'var(--sol-text-faint)', fontFamily: 'var(--font-mono)' }}>{step}</span>
              )}
            </span>
            <SubagentFacts agent={agent} />
            <ChevronRight size={12} aria-hidden="true" className="shrink-0" style={{ color: 'var(--sol-text-faint)' }} />
          </button>
        )
      })}
    </div>
  )
}
