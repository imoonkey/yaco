import { useMemo } from 'react'
import { fetchSessionFiles } from '../hooks/useApi'
import { useWorkspaceCommands, useWorkspaceEnv } from '../workspace/context'
import { checkoutOf, filesIn, type ChatPlace } from './filePaths'
import { useFileRefs, type FileRefs } from './useFileRefs'

export interface ChatFiles extends FileRefs {
  /** Absent while another checkout is open: the editor shows no file of this one. */
  place?: ChatPlace
  showChanges: (folder: string) => void
}

export function useChatFiles(handle: string, sessionPath: string | undefined): ChatFiles {
  const { project, worktrees } = useWorkspaceEnv()
  const commands = useWorkspaceCommands()
  const root = project.effectivePath
  const isOpen = sessionPath !== undefined && checkoutOf(sessionPath, [project.path, ...worktrees.map(w => w.id)]) === root
  const place = useMemo(() => (isOpen ? { root, folder: sessionPath } : undefined), [isOpen, root, sessionPath])
  const files = useFileRefs(place, async ({ folder }) =>
    filesIn(folder, await fetchSessionFiles(handle, new AbortController().signal)))

  return { ...files, showChanges: folder => commands.showChangesOf(folder, handle) }
}
