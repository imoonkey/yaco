import { useEffect, useMemo, useRef } from 'react'
import type { AgentSession } from '../types'
import { useWorkspaceCommands, useWorkspaceDataContext } from '../workspace/context'

/** The other sessions of the project, for the names in a chat. `ts` is the time of the message. */
export interface ChatPeers {
  opens: (name: string, ts: string | null) => boolean
  open: (name: string, ts: string | null) => void
}

type Named = Pick<AgentSession, 'name' | 'createdAt'>

/** A session that started after the message only has the name of the one that wrote it. */
export function peerFor<T extends Named>(sessions: T[], name: string, ts: string | null): T | undefined {
  return sessions.find(({ name: own, createdAt }) => own === name && ts !== null && createdAt !== undefined && Date.parse(createdAt) <= Date.parse(ts))
}

/** Stable while the sessions are the same: a new one draws each message again. */
export function useChatPeers(): ChatPeers {
  const { projectSessions } = useWorkspaceDataContext().sessions
  const commands = useWorkspaceCommands()
  const now = useRef({ projectSessions, commands })
  useEffect(() => { now.current = { projectSessions, commands } })
  const known = JSON.stringify(projectSessions.map(({ name, createdAt }) => ({ name, createdAt })).sort((a, b) => (a.name < b.name ? -1 : 1)))
  return useMemo(() => {
    const sessions = JSON.parse(known) as Named[]
    return {
      opens: (name, ts) => peerFor(sessions, name, ts) !== undefined,
      open: (name, ts) => {
        const row = peerFor(now.current.projectSessions, name, ts)
        if (row) now.current.commands.openRow(row)
      },
    }
  }, [known])
}
