import type { StateKind } from '../components/StateMark'
import { stateKind, waitLabel } from '../lib/sessionLook'
import type { AgentSession } from '../types'
import type { SessionWait } from '../workspace/sessionGroups'
import type { TaskState } from './taskGraphModel'

export type AgentLook = { kind: StateKind; label: string; notice?: string }
/** The agents with a session, by handle. Null while the sessions are not known. */
export type AgentLooks = ReadonlyMap<string, AgentLook> | null

const LABEL: Record<StateKind, string> = {
  waits: 'Needs you', crashed: 'Crashed', stopped: 'Usage limit', 'your-turn': 'Your turn',
  works: 'Working', starting: 'Starting', quiet: 'Idle', gone: 'No session here',
}
const GONE: AgentLook = { kind: 'gone', label: LABEL.gone }
const MOST_URGENT_FIRST = Object.keys(LABEL) as StateKind[]

export function agentLook(session: AgentSession, wait: SessionWait['kind'] | undefined): AgentLook {
  if (wait === 'with-parent') return { kind: 'works', label: 'Asked its parent' }
  const working = session.status === 'processing'
  if (working && wait === 'needs-you') return { kind: 'waits', label: 'Has a question', notice: session.question?.text }
  if (working && wait === 'ready') return { kind: 'works', label: 'Replied', notice: session.notice }
  const kind = stateKind(session, wait === 'ready')
  const isWaiting = kind !== 'works' && kind !== 'starting' && kind !== 'quiet'
  return { kind, label: waitLabel(session) ?? LABEL[kind], notice: isWaiting ? session.notice : undefined }
}

export const lookOf = (looks: NonNullable<AgentLooks>, agent: string): AgentLook => looks.get(agent) ?? GONE

/** Nobody works on a closed task, so the state of its agent says nothing there. */
export const looksForTask = (looks: AgentLooks, state: TaskState): AgentLooks =>
  state === 'done' || state === 'cancelled' ? null : looks

export function mostUrgent(looks: NonNullable<AgentLooks>, agents: string[]): StateKind {
  const kinds = new Set(agents.map(agent => lookOf(looks, agent).kind))
  return MOST_URGENT_FIRST.find(kind => kinds.has(kind))!
}
