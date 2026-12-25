import type { StateKind } from '../components/StateMark'
import type { AgentSession, BlockReason } from '../types'

const BLOCK_REASON_LABEL: Record<BlockReason, string> = {
  permission: 'Needs approval',
  question: 'Has a question',
  trust: 'Needs trust review',
}

export function stateKind({ status, idleReason }: AgentSession, yourTurn: boolean): StateKind {
  if (idleReason === 'limit') return 'stopped'
  if (status === 'blocked') return 'waits'
  if (status === 'crashed' || status === 'starting') return status
  if (status === 'processing') return 'works'
  return yourTurn ? 'your-turn' : 'quiet'
}

export function waitLabel(session: AgentSession): string | null {
  if (session.status === 'blocked') return session.blockReason ? BLOCK_REASON_LABEL[session.blockReason] : 'Needs you'
  if (session.idleReason === 'limit') return 'Usage limit'
  return session.status === 'crashed' ? `Crashed (exit ${session.exitCode ?? '?'})` : null
}
