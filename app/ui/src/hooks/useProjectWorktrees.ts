import { useCallback } from 'react'
import { fetchJson, usePolling } from './useApi'
import { useSSERefresh } from './useSSE'
import { lastAnswers } from '../lib/lastAnswers'

export interface WorktreeInfo {
  id: string         // absolute path
  name: string
  branch: string
  head: string
  isPrimary: boolean
  dirty: boolean
  ahead: number
  behind: number
  /** A rebase of `branch` is not complete there. */
  rebasing?: true
}

const NONE: WorktreeInfo[] = []
const keptWorktrees = lastAnswers<WorktreeInfo[]>(40)

/** A list that is not `current` can lack a new worktree. */
export function useProjectWorktrees(projectName: string | null): { worktrees: WorktreeInfo[]; current: boolean; refresh: () => Promise<void> } {
  const fetcher = useCallback(async (signal: AbortSignal) => (projectName
    ? (await fetchJson<{ worktrees?: WorktreeInfo[] }>(`/worktrees/${encodeURIComponent(projectName)}`, signal)).worktrees ?? NONE
    : NONE), [projectName])
  const scope = { project: projectName }
  const { data, current, refresh } = usePolling(fetcher, 60_000, 'worktrees', { scope, last: { answers: keptWorktrees, key: projectName ?? '' } })
  useSSERefresh('filetree', () => { void refresh() }, scope)

  return { worktrees: data ?? NONE, current, refresh }
}
