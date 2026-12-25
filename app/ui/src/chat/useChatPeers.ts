import { useEffect, useMemo, useRef } from 'react'
import { useWorkspaceCommands, useWorkspaceDataContext } from '../workspace/context'

/** The other sessions of the project, for the names in a chat. */
export interface ChatPeers {
  live: ReadonlySet<string>
  open: (name: string) => void
}

/** Stable while the names are the same: a new one draws each message again. */
export function useChatPeers(): ChatPeers {
  const { projectSessions } = useWorkspaceDataContext().sessions
  const commands = useWorkspaceCommands()
  const now = useRef({ projectSessions, commands })
  useEffect(() => { now.current = { projectSessions, commands } })
  const names = JSON.stringify(projectSessions.map(({ name }) => name).sort())
  return useMemo(() => ({
    live: new Set(JSON.parse(names) as string[]),
    open: (name) => {
      const row = now.current.projectSessions.find(session => session.name === name)
      if (row) now.current.commands.openRow(row)
    },
  }), [names])
}
