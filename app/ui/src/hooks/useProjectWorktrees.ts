import { useState, useEffect, useCallback, useRef } from 'react'
import { useSSERefresh } from './useSSE'

/** One git-registered worktree of a project (mirrors the server's WorktreeInfo).
 *  `id` is the worktree's absolute path — the stable identity that replaces the
 *  old `<slug>` identity. */
export interface WorktreeInfo {
  id: string         // absolute path — stable identifier
  name: string       // display label ("<repo> (primary)" | basename)
  branch: string     // "task/foo" | "(detached)" | "(bare)"
  head: string       // short sha
  isPrimary: boolean // the main working tree
  dirty: boolean
  ahead: number
  behind: number
}

const NONE: WorktreeInfo[] = []

/**
 * Enumerate every git-registered worktree of a project (primary + linked) from
 * `GET /api/worktrees/:project`. The source of truth is `git worktree list`, so
 * manually-created and task-less worktrees appear — unlike the old task-derived
 * list, which only surfaced worktrees referenced by an active task. Empty until the
 * list of this project is loaded.
 */
export function useProjectWorktrees(projectName: string | null): WorktreeInfo[] {
  const [loaded, setLoaded] = useState<{ project: string | null; worktrees: WorktreeInfo[] }>({ project: null, worktrees: NONE })
  const currentProject = useRef(projectName)

  const fetch_ = useCallback(async (signal?: AbortSignal) => {
    if (!projectName) return
    const project = projectName
    try {
      const res = await fetch(`/api/worktrees/${encodeURIComponent(project)}`, { signal })
      if (!res.ok || currentProject.current !== project) return
      const data = await res.json() as { worktrees: WorktreeInfo[] }
      if (currentProject.current !== project) return
      setLoaded({ project, worktrees: data.worktrees ?? NONE })
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
    }
  }, [projectName])

  useEffect(() => {
    currentProject.current = projectName
    const ac = new AbortController()
    // fetch_() sets state only after its await — no synchronous cascading render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetch_(ac.signal)
    const id = setInterval(() => void fetch_(), 60_000)
    return () => { ac.abort(); clearInterval(id) }
  }, [fetch_, projectName])

  useSSERefresh('filetree', fetch_)
  useSSERefresh('worktrees', fetch_)

  return loaded.project === projectName ? loaded.worktrees : NONE
}
