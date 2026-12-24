import { useEffect, useState } from 'react'
import { store } from '../lib/storage'
import { useProjectWorktrees, type WorktreeInfo } from './useProjectWorktrees'

const storageKey = (project: string) => `yaco-worktree:${project}`

const loadWorktree = (project: string) => project ? localStorage.getItem(storageKey(project)) : null

function saveWorktree(project: string, worktree: string | null) {
  if (worktree) store(storageKey(project), worktree)
  else localStorage.removeItem(storageKey(project))
}

/** The selected worktree (abspath, null = primary) of the active project, remembered
 *  per project. */
export function useActiveWorktree(project: string): {
  worktrees: WorktreeInfo[]
  activeWorktree: string | null
  setActiveWorktree: (id: string | null) => void
} {
  const worktrees = useProjectWorktrees(project || null)
  const [activeWorktree, setActiveWorktree] = useState(() => loadWorktree(project))

  // Adjust during render: the workspace of a project must never mount with the
  // worktree of another project.
  const [prevProject, setPrevProject] = useState(project)
  if (project !== prevProject) {
    setPrevProject(project)
    setActiveWorktree(loadWorktree(project))
  } else if (activeWorktree && worktrees.length > 0 && !worktrees.some(w => w.id === activeWorktree)) {
    // The list always has the primary once loaded, so an empty one is "not loaded yet".
    setActiveWorktree(null)
  }

  useEffect(() => {
    if (!project) return
    saveWorktree(project, activeWorktree)
  }, [project, activeWorktree])
  return { worktrees, activeWorktree, setActiveWorktree }
}
