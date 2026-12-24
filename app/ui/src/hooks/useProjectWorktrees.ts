import { useCallback } from 'react'
import { fetchJson, usePolling } from './useApi'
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
  const fetcher = useCallback(async (signal: AbortSignal) => ({
    projectName,
    worktrees: projectName
      ? (await fetchJson<{ worktrees?: WorktreeInfo[] }>(`/worktrees/${encodeURIComponent(projectName)}`, signal)).worktrees ?? NONE
      : NONE,
  }), [projectName])
  const scope = { project: projectName }
  const { data, refresh } = usePolling(fetcher, 60_000, 'worktrees', { scope })
  useSSERefresh('filetree', () => { void refresh() }, scope)

  return data?.projectName === projectName ? data.worktrees : NONE
}
