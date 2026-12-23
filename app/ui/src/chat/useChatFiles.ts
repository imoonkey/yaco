// The files that a chat names: a tap opens one as the explorer does.
import { useCallback, useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { fileExists } from '../hooks/useApi'
import { useWorkspaceCommands, useWorkspaceEnv } from '../workspace/context'
import { checkoutOf, type FileRef } from './filePaths'

export interface ChatFiles {
  /** That of the session, while its checkout is the open one: the editor shows no other. */
  folder?: string
  open: (file: FileRef) => void
}

export function useChatFiles(sessionPath: string | undefined): ChatFiles {
  const { project, worktrees } = useWorkspaceEnv()
  const commands = useWorkspaceCommands()
  const now = useRef({ project, commands })
  useEffect(() => { now.current = { project, commands } })

  const open = useCallback(({ path, line }: FileRef) => {
    const { name: projectName, effectivePath: root, worktree } = now.current.project
    const name = path.slice(root.length + 1)
    void fileExists(projectName, name, worktree).then((exists) => {
      // The answer can come after a switch to another checkout.
      if (now.current.project.effectivePath !== root) return
      if (!exists) toast.error(`File not found: ${name}`)
      else if (line === undefined) now.current.commands.openFile(name)
      else now.current.commands.openFileAtLine(name, line)
    }, (e: unknown) => { toast.error(`Cannot open ${name}: ${e instanceof Error ? e.message : String(e)}`) })
  }, [])

  const isOpen = sessionPath !== undefined
    && checkoutOf(sessionPath, [project.path, ...worktrees.map(w => w.id)]) === project.effectivePath
  return { folder: isOpen ? sessionPath : undefined, open }
}
