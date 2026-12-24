import { readProjectHistory } from 'yaco-cli/core/agent'
import { isErr } from 'yaco-cli/core/result'
import type { AgentSession } from './agent'
import { PENDING_SESSION_ID } from './constants'

/** A History-tab row in the app/UI shape. The CLI surface uses `sessionId` and
 *  `updatedAt`; those map to `id` and `modified` here. */
export interface HistorySession {
  id: string
  provider: string
  title: string | null
  summary: string
  created: string
  modified: string
  tokens: number | null
  gitBranch: string | null
  liveSessionName: string | null
}

/** The merged session history of a project, sorted and capped by the CLI's reader. The live
 *  sessions are an input: the reader does not look at session state.
 *  -> See: `doc/main/cli/read-path.md`. */
export async function getHistory(
  projectPath: string,
  liveSessions: AgentSession[],
): Promise<HistorySession[]> {
  const window = await readProjectHistory(
    projectPath,
    liveSessions.map(s => ({
      handle: s.name,
      sessionId: s.sessionId,
      spawnedBy: s.spawnedBy ?? null,
      parentSession: s.parentSession ?? null,
    })),
  )
  if (isErr(window)) {
    throw new Error(`yaco agent history failed [${window.code}]: ${window.message}`)
  }

  const liveMap = new Map<string, string>()
  for (const s of liveSessions) {
    if (s.sessionId && s.sessionId !== PENDING_SESSION_ID) {
      liveMap.set(s.sessionId, s.name)
    }
  }

  return window.value.rows.map(row => ({
    id: row.sessionId,
    provider: row.provider,
    title: row.title,
    summary: row.summary,
    created: row.created,
    modified: row.updatedAt,
    tokens: row.tokens,
    gitBranch: row.gitBranch,
    liveSessionName: liveMap.get(row.sessionId) ?? null,
  }))
}
