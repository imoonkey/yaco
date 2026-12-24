// The subagents that the log names, with what became of each. Pure.
// -> See: doc/main/app/ui/chat-view.md#subagents
import { offsetOf, type ChatItem } from './transcript'

/** `unknown`: the log has no end, and what could still write one is gone. */
export type SubagentState = 'running' | 'done' | 'failed' | 'stopped' | 'unknown'

export interface Subagent {
  /** Of the call that started it. */
  callId: string
  /** Absent until the log tells it. */
  agentId?: string
  name: string
  role?: string
  state: SubagentState
  /** Of its last run: a message can wake it up after its end. */
  startedAt: string | null
  durationMs?: number
}

export const SUBAGENT_STATE_TEXT: Record<SubagentState, string> = {
  running: 'working', done: 'done', failed: 'failed', stopped: 'stopped', unknown: 'no result',
}

/** The id that the server finds its log with. */
export const refOf = ({ agentId, callId }: Subagent): string => agentId ?? callId

const isOf = (id: string) => ({ agentId, callId }: Subagent): boolean => agentId === id || callId === id

export const findSubagent = (agents: ReadonlyMap<string, Subagent>, id: string): Subagent | undefined =>
  [...agents.values()].find(isOf(id))

function runTime(from: string | null, to: string | null): { durationMs?: number } {
  return from && to ? { durationMs: Math.max(0, Date.parse(to) - Date.parse(from)) } : {}
}

export interface FoldContext {
  /** When the process of the agent began: its subagents end with it. */
  process?: string
  /** The ids of the calls that run now. */
  running: ReadonlySet<string>
  /** A call from this offset on can still get a result. */
  pendingFrom: number
}

/** By `callId`. */
export function foldSubagents(items: ChatItem[], { process, running, pendingFrom }: FoldContext): ReadonlyMap<string, Subagent> {
  const agents = new Map<string, Subagent>()
  const byAgentId = new Map<string, string>()
  /** Whose state the log tells. */
  const told = new Set<string>()
  const isOfOldProcess = (ts: string | null) => process !== undefined && ts !== null && Date.parse(ts) < Date.parse(process)
  const set = (agent: Subagent, change: Partial<Subagent>) => agents.set(agent.callId, { ...agent, ...change })

  for (const item of items) {
    if (item.kind === 'subagent') {
      const { callId, agentId, name, role, ts } = item
      const isPending = running.has(callId) || offsetOf(item) >= pendingFrom
      agents.set(callId, { callId, agentId, name, role, startedAt: ts, state: isPending ? 'running' : 'unknown' })
      if (agentId) byAgentId.set(agentId, callId)
    } else if (item.kind === 'subagent_state') {
      const agent = agents.get(byAgentId.get(item.agentId) ?? item.callId ?? '')
      if (!agent) continue // It started before what is loaded.
      byAgentId.set(item.agentId, agent.callId)
      const { agentId, state, ts, durationMs } = item
      const isRestart = state === 'running' && told.has(agent.callId)
        && (agent.state !== 'running' || (isOfOldProcess(agent.startedAt) && !isOfOldProcess(ts)))
      told.add(agent.callId)
      if (state === 'running') set(agent, { agentId, state, durationMs: undefined, ...(isRestart && { startedAt: ts }) })
      else set(agent, { agentId, state, ...(durationMs === undefined ? runTime(agent.startedAt, ts) : { durationMs }) })
    } else if (item.kind === 'tool_result') {
      const agent = agents.get(item.callId)
      if (agent) set(agent, { state: item.isError ? 'failed' : 'done', ...runTime(agent.startedAt, item.ts) })
    }
  }
  for (const agent of agents.values()) {
    if (agent.state === 'running' && isOfOldProcess(agent.startedAt)) set(agent, { state: 'unknown' })
  }
  return agents
}
