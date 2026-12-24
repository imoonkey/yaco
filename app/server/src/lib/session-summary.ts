import { readSessionSummaries } from 'yaco-cli/core/agent/summaries'
import { isErr } from 'yaco-cli/core/result'
import type { AgentSession } from './agent'
import { PENDING_SESSION_ID } from './constants'

function isResolvableSessionId(id: string): boolean {
  return !!id && id !== PENDING_SESSION_ID
}

/** Only labels that exist: a session without one is read again. */
const summaryCache = new Map<string, string>()
const lastStatus = new Map<string, AgentSession['status']>()

function cacheKey(s: Pick<AgentSession, 'provider' | 'sessionId' | 'sessionPath'>): string {
  return JSON.stringify([s.provider, s.sessionId, s.sessionPath])
}

/** A label from before the last invalidation is not stored. */
let epoch = 0
export const summaryEpoch = (): number => epoch

export function invalidateSummaryCache(): void {
  epoch++
  summaryCache.clear()
  lastStatus.clear()
}

/** `readEpoch` is the `summaryEpoch()` from the start of the read that gave `sessions`. */
export async function resolveSessionSummaries(
  sessions: AgentSession[],
  readEpoch = epoch,
): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  if (sessions.length === 0) return result

  const misses: AgentSession[] = []

  for (const s of sessions) {
    if (!isResolvableSessionId(s.sessionId)) continue
    const key = cacheKey(s)

    // A turn can change the label. With `blocked`, because a turn can also end from there.
    const prevStatus = lastStatus.get(key)
    const wasActive = prevStatus === 'processing' || prevStatus === 'blocked'
    if (wasActive && s.status === 'idle') summaryCache.delete(key)
    lastStatus.set(key, s.status)

    const cached = summaryCache.get(key)
    if (cached !== undefined) {
      result.set(s.name, cached)
      continue
    }

    misses.push(s)
  }

  if (misses.length === 0) return result

  const summaries = await readSessionSummaries(
    misses.map(s => ({
      handle: s.name,
      provider: s.provider,
      sessionId: s.sessionId,
      sessionPath: s.sessionPath,
    })),
  )
  if (isErr(summaries)) {
    console.warn(`[session-summary] summary read failed [${summaries.code}]: ${summaries.message}`)
    return result
  }

  const byHandle = new Map(summaries.value.map(x => [x.handle, x.label]))
  for (const s of misses) {
    const label = byHandle.get(s.name)
    if (label === undefined) continue
    if (readEpoch === epoch) summaryCache.set(cacheKey(s), label)
    result.set(s.name, label)
  }

  return result
}
