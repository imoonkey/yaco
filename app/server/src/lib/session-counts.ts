import type { AgentSession } from './agent'

interface SessionCount {
  active: number
  total: number
}

const ACTIVE_STATUSES: ReadonlySet<AgentSession['status']> = new Set(['processing', 'starting', 'blocked'])

export function computeProjectSessionCounts(
  sessions: Pick<AgentSession, 'project' | 'status'>[],
): Record<string, SessionCount> {
  const counts: Record<string, SessionCount> = {}
  for (const s of sessions) {
    const c = counts[s.project] ??= { active: 0, total: 0 }
    c.total++
    if (ACTIVE_STATUSES.has(s.status)) c.active++
  }
  return counts
}
