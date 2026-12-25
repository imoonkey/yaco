import { useCallback } from 'react'
import { fetchJson, usePolling } from './useApi'
import { useSSERefresh } from './useSSE'

export interface WorktreeInfo {
  id: string         // absolute path
  name: string
  branch: string
  head: string
  isPrimary: boolean
  dirty: boolean
  ahead: number
  behind: number
}

const NONE: WorktreeInfo[] = []

export function useProjectWorktrees(projectName: string | null): WorktreeInfo[] {
  const fetcher = useCallback(async (signal: AbortSignal) => (projectName
    ? (await fetchJson<{ worktrees?: WorktreeInfo[] }>(`/worktrees/${encodeURIComponent(projectName)}`, signal)).worktrees ?? NONE
    : NONE), [projectName])
  const scope = { project: projectName }
  const { data, refresh } = usePolling(fetcher, 60_000, 'worktrees', { scope })
  useSSERefresh('filetree', () => { void refresh() }, scope)

  return data ?? NONE
}
