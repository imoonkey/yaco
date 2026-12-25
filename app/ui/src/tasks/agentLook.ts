import type { StateKind } from '../components/StateMark'
import { stateKind, waitLabel } from '../lib/sessionLook'
import type { AgentSession } from '../types'
import { groupOf, type SessionGroup, type SessionWait } from '../workspace/sessionGroups'
import type { TaskState } from './taskGraphModel'

export type AgentLook = {
  kind: StateKind
  label: string
  notice?: string
  group: Exclude<SessionGroup, 'Pinned'>
  /** When the wait or the state began (epoch ms), 0 when it is not known. */
  since: number
}
/** The agents with a session, by handle. Null while the sessions are not known. */
export type AgentLooks = ReadonlyMap<string, AgentLook> | null

const LABEL: Record<StateKind, string> = {
  waits: 'Needs you', crashed: 'Crashed', stopped: 'Usage limit', 'your-turn': 'Your turn',
  works: 'Working', starting: 'Starting', quiet: 'Idle', gone: 'No session here',
}
const GONE: AgentLook = { kind: 'gone', label: LABEL.gone, group: 'Quiet', since: 0 }
const MOST_URGENT_FIRST = Object.keys(LABEL) as StateKind[]

function wordsOf(session: AgentSession, wait: SessionWait['kind'] | undefined): Pick<AgentLook, 'kind' | 'label' | 'notice'> {
  if (wait === 'with-parent') return { kind: 'works', label: 'Asked its parent' }
  const working = session.status === 'processing'
  if (working && wait === 'needs-you') return { kind: 'waits', label: 'Has a question', notice: session.question?.text }
  if (working && wait === 'ready') return { kind: 'works', label: 'Replied', notice: session.notice }
  const kind = stateKind(session, wait === 'ready')
  const isWaiting = kind !== 'works' && kind !== 'starting' && kind !== 'quiet'
  return { kind, label: waitLabel(session) ?? LABEL[kind], notice: isWaiting ? session.notice : undefined }
}

export function agentLook(session: AgentSession, wait: SessionWait | undefined): AgentLook {
  const words = wordsOf(session, wait?.kind)
  // Its task cannot go on without the user, also when the bell has no row for it.
  const isStuck = words.kind === 'waits' || words.kind === 'crashed' || words.kind === 'stopped'
  return {
    ...words,
    group: isStuck ? 'Needs you' : groupOf(wait ? [wait.kind] : [], [session.status]),
    since: wait?.since || Date.parse(session.statusEnteredAt ?? '') || 0,
  }
}

export const lookOf = (looks: NonNullable<AgentLooks>, agent: string): AgentLook => looks.get(agent) ?? GONE

/** Nobody works on a closed task, so the state of its agent says nothing there. */
export const looksForTask = (looks: AgentLooks, state: TaskState): AgentLooks =>
  state === 'done' || state === 'cancelled' ? null : looks

export const mostUrgentAgent = (looks: NonNullable<AgentLooks>, agents: string[]): string => {
  const rank = (agent: string) => MOST_URGENT_FIRST.indexOf(lookOf(looks, agent).kind)
  return agents.reduce((first, agent) => (rank(agent) < rank(first) ? agent : first))
}
