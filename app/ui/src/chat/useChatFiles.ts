// The files that a chat names: a tap opens one as the explorer does.
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { fetchSessionFiles, fileExists } from '../hooks/useApi'
import { useWorkspaceCommands, useWorkspaceEnv } from '../workspace/context'
import { candidates, checkoutOf, matches, type ChatPlace, type FileRef } from './filePaths'
import { errorText } from '../lib/apiError'

export interface ChatFiles {
  /** Of the session, while its checkout is the open one: the editor shows no other. */
  place?: ChatPlace
  open: (file: FileRef) => void
}

export function useChatFiles(handle: string, sessionPath: string | undefined): ChatFiles {
  const { project, worktrees } = useWorkspaceEnv()
  const commands = useWorkspaceCommands()
  const root = project.effectivePath
  const isOpen = sessionPath !== undefined && checkoutOf(sessionPath, [project.path, ...worktrees.map(w => w.id)]) === root
  const place = useMemo(() => (isOpen ? { root, folder: sessionPath } : undefined), [isOpen, root, sessionPath])
  const now = useRef({ project, commands, place })
  useEffect(() => { now.current = { project, commands, place } })

  const open = useCallback((file: FileRef) => {
    const { project: { name: projectName, worktree }, place } = now.current
    if (!place) return
    const inRoot = (path: string) => path.slice(place.root.length + 1)

    const exists = (path: string) => fileExists(projectName, inRoot(path), worktree)

    /** The file, and whether the agent can mean another one. */
    const find = async (): Promise<{ path?: string; unsure?: boolean }> => {
      const isFolderUnknown = file.folder === undefined && !file.name.startsWith('/')
      const paths = candidates(place, file)
      const exist = await Promise.all(paths.map(exists))
      const path = paths.find((_, i) => exist[i])
      if (path !== undefined || file.name.startsWith('/')) return { path, unsure: isFolderUnknown }
      const index = await fetchSessionFiles(handle, new AbortController().signal)
      const found: string[] = []
      for (const match of matches(place, file, index.flatMap(({ type, path }) => (type === 'file' ? [`${place.folder}/${path}`] : [])))) {
        // The index can have a file that is deleted.
        if (await exists(match)) found.push(match)
        if (found.length === 2) break
      }
      return { path: found[0], unsure: isFolderUnknown || found.length > 1 }
    }
    void find().then(({ path, unsure }) => {
      // The answer can come after a switch to another checkout.
      if (now.current.place?.root !== place.root) return
      if (path === undefined) return void toast.error(`File not found: ${file.name}`)
      if (unsure) toast(`Opened ${inRoot(path)}. The agent can mean another ${file.name}.`)
      if (file.line === undefined) now.current.commands.openFile(inRoot(path))
      else now.current.commands.openFileAtLine(inRoot(path), file.line)
    }, (e: unknown) => { toast.error(`Cannot open ${file.name}: ${errorText(e)}`) })
  }, [handle])

  return { place, open }
}
