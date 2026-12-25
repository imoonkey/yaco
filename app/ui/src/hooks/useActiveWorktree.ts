import { useEffect, useLayoutEffect, useState } from 'react'
import { toast } from 'sonner'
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
  /** False while `worktrees` can lack a new one. */
  isListCurrent: boolean
  activeWorktree: string | null
  setActiveWorktree: (id: string | null) => void
  refreshWorktrees: () => Promise<void>
} {
  const { worktrees, current, refresh: refreshWorktrees } = useProjectWorktrees(project || null)
  const [activeWorktree, setActiveWorktree] = useState(() => loadWorktree(project))

  // During render: the workspace of a project must never mount with the worktree of another one.
  const [gone, setGone] = useState<string | null>(null)
  const [prevProject, setPrevProject] = useState(project)
  if (project !== prevProject) {
    setPrevProject(project)
    setActiveWorktree(loadWorktree(project))
  } else if (activeWorktree && current && worktrees.length > 0 && !worktrees.some(w => w.id === activeWorktree)) {
    setActiveWorktree(null)
    setGone(activeWorktree)
  }

  useEffect(() => {
    if (!project) return
    saveWorktree(project, activeWorktree)
  }, [project, activeWorktree])
  // Before the other effects: an offer of a draft (`useGoneDrafts`) must come on top of it.
  useLayoutEffect(() => {
    if (gone) toast(`The worktree ${gone.split('/').pop()} is gone. This is the main folder`, { id: `gone:${gone}` })
  }, [gone])
  // An old list without the active one would show the primary as the active one.
  const lacksActive = !current && activeWorktree && !worktrees.some(w => w.id === activeWorktree)
  return { worktrees: lacksActive ? NO_WORKTREES : worktrees, isListCurrent: current, activeWorktree, setActiveWorktree, refreshWorktrees }
}
