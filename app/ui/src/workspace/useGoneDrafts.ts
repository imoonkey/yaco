import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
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
  forget: (path: string, worktree: string, draft: string) => void
}): void {
  const offersRef = useRef(new Map<string, string>())
  useEffect(() => {
    if (!isListCurrent || worktrees.length === 0) return
    const offers = offersRef.current
    for (const [id, worktree] of offers) {
      if (!worktrees.some(w => w.id === worktree)) continue
      offers.delete(id) // First: the end of the offer must not take the draft with it.
      toast.dismiss(id)
    }
    for (const [worktree, files] of Object.entries(filesByWorktree)) {
      if (worktree === projectPath || worktrees.some(w => w.id === worktree)) continue
      for (const [path, { draft }] of Object.entries(files)) {
        const id = `gone:${worktree}:${path}`
        if (draft === null || offers.has(id)) continue
        offers.set(id, worktree)
        const name = worktree.split('/').pop()
        offerCopy(`The worktree ${name} is gone. Your edits of ${path} were not saved`, draft, id, () => {
          if (offers.has(id)) forget(path, worktree, draft)
        })
      }
    }
  }, [filesByWorktree, projectPath, worktrees, isListCurrent, forget])
}
