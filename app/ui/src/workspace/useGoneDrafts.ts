import { useEffect, useRef } from 'react'
import type { FileState } from '../hooks/workspaceTypes'
import type { WorktreeInfo } from '../hooks/useProjectWorktrees'
import { offerCopy } from '../lib/offerCopy'

/** Nothing on the page shows the files of a removed worktree. The drafts stay in the storage, and come
 * again with the next load, until the user copies or closes them: the folder can also be on a disk
 * that is away. */
export function useGoneDrafts({ filesByWorktree, projectPath, worktrees, isListCurrent, forget }: {
  filesByWorktree: Record<string, Record<string, FileState>>
  projectPath: string
  worktrees: WorktreeInfo[]
  isListCurrent: boolean
  forget: (path: string, worktree: string) => void
}): void {
  const offeredRef = useRef(new Set<string>())
  useEffect(() => {
    if (!isListCurrent || worktrees.length === 0) return
    for (const [worktree, files] of Object.entries(filesByWorktree)) {
      if (worktree === projectPath || worktrees.some(({ id }) => id === worktree)) continue
      for (const [path, { draft }] of Object.entries(files)) {
        const id = `gone:${worktree}:${path}`
        if (draft === null || offeredRef.current.has(id)) continue
        offeredRef.current.add(id)
        const name = worktree.split('/').pop()
        offerCopy(`The worktree ${name} was removed. Your edits of ${path} were not saved`, draft, id, () => forget(path, worktree))
      }
    }
  }, [filesByWorktree, projectPath, worktrees, isListCurrent, forget])
}
