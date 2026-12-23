// A tap on a file path in a chat: open it as the explorer does.
import { useCallback, useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { fileExists } from '../hooks/useApi'
import { useWorkspaceCommands, useWorkspaceEnv } from '../workspace/context'
import { checkoutOf, type FileRef } from './filePaths'

/** `folder` is that of the session. The editor shows the files of one checkout, so a file
 *  of another one does not open. */
export function useOpenFile(): (folder: string, file: FileRef) => void {
  const env = useWorkspaceEnv()
  const commands = useWorkspaceCommands()
  const now = useRef({ env, commands })
  useEffect(() => { now.current = { env, commands } })

  return useCallback((folder, { path, line }) => {
    const { project, worktrees } = now.current.env
    const root = checkoutOf(folder, [project.path, ...worktrees.map(w => w.id)])
    if (root !== project.effectivePath) {
      toast.error(`The file is in another checkout: ${root ?? folder}`)
      return
    }
    const name = path.slice(root.length + 1)
    void fileExists(project.name, name, project.worktree).then((exists) => {
      // The answer can come after a switch to another checkout.
      if (now.current.env.project.effectivePath !== root) return
      if (!exists) toast.error(`File not found: ${name}`)
      else if (line === undefined) now.current.commands.openFile(name)
      else now.current.commands.openFileAtLine(name, line)
    }, (e: unknown) => { toast.error(`Cannot open ${name}: ${e instanceof Error ? e.message : String(e)}`) })
  }, [])
}
