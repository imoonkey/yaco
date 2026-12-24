// The files that a chat names: a tap opens one as the explorer does.
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { fetchSessionFiles, fileExists } from '../hooks/useApi'
import { useWorkspaceCommands, useWorkspaceEnv } from '../workspace/context'
import { candidates, checkoutOf, matches, type ChatPlace, type FileRef } from './filePaths'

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

    /** The files that it can be, the best first. More than one: it is a guess. */
    const find = async (): Promise<string[]> => {
      const paths = candidates(place, file)
      const exist = await Promise.all(paths.map(path => fileExists(projectName, inRoot(path), worktree)))
      const found = paths.find((_, i) => exist[i])
      if (found !== undefined || file.name.startsWith('/')) return found === undefined ? [] : [found]
      const index = await fetchSessionFiles(handle, new AbortController().signal)
      return matches(place, file, index.flatMap(({ type, path }) => (type === 'file' ? [`${place.folder}/${path}`] : [])))
    }
    void find().then(([path, ...others]) => {
      // The answer can come after a switch to another checkout.
      if (now.current.place?.root !== place.root) return
      if (path === undefined) return void toast.error(`File not found: ${file.name}`)
      if (others.length > 0) toast(`${others.length + 1} files match ${file.name}. Opened ${inRoot(path)}`)
      if (file.line === undefined) now.current.commands.openFile(inRoot(path))
      else now.current.commands.openFileAtLine(inRoot(path), file.line)
    }, (e: unknown) => { toast.error(`Cannot open ${file.name}: ${e instanceof Error ? e.message : String(e)}`) })
  }, [handle])

  return { place, open }
}
