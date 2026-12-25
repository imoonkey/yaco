import { useEffect, useState } from 'react'
import { store } from '../lib/storage'
import { useProjectWorktrees, type WorktreeInfo } from './useProjectWorktrees'

const NO_WORKTREES: WorktreeInfo[] = []

const storageKey = (project: string) => `yaco-worktree:${project}`

const loadWorktree = (project: string) => project ? localStorage.getItem(storageKey(project)) : null

function saveWorktree(project: string, worktree: string | null) {
  if (worktree) store(storageKey(project), worktree)
  else localStorage.removeItem(storageKey(project))
}

export function useActiveWorktree(project: string): {
  worktrees: WorktreeInfo[]
  activeWorktree: string | null
  setActiveWorktree: (id: string | null) => void
  refreshWorktrees: () => Promise<void>
} {
  const { worktrees, current, refresh: refreshWorktrees } = useProjectWorktrees(project || null)
  const [activeWorktree, setActiveWorktree] = useState(() => loadWorktree(project))

  // During render: the workspace of a project must never mount with the worktree of another one.
  const [prevProject, setPrevProject] = useState(project)
  if (project !== prevProject) {
    setPrevProject(project)
    setActiveWorktree(loadWorktree(project))
  } else if (activeWorktree && current && worktrees.length > 0 && !worktrees.some(w => w.id === activeWorktree)) {
    setActiveWorktree(null)
  }

  useEffect(() => {
    if (!project) return
    saveWorktree(project, activeWorktree)
  }, [project, activeWorktree])
  // An old list without the active one would show the primary as the active one.
  const lacksActive = !current && activeWorktree && !worktrees.some(w => w.id === activeWorktree)
  return { worktrees: lacksActive ? NO_WORKTREES : worktrees, activeWorktree, setActiveWorktree, refreshWorktrees }
}
