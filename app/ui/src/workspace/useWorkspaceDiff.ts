import { useState, useEffect, useMemo } from 'react'
import { fetchGitBaseline, fetchGitDiff } from '../hooks/useApi'
import { buildEditorBufferDiff } from '../lib/editorBufferDiff'
import { parseDiff, type DiffHunk, type ParsedFileDiff } from '../lib/parseDiff'
import { useSignalCount } from '../hooks/useSSE'
import { useSteadyLoad } from '../hooks/useSteadyLoad'
import { keepEqual } from '../lib/refresh'
import { useThrottledValue } from '../hooks/useThrottledValue'

// Or a large document is compared again at each keystroke.
const EDITOR_DIFF_THROTTLE_MS = 120

export type DiffState = {
  raw: string | null
  parsed: ParsedFileDiff | null
  loading: boolean
}

interface UseWorkspaceDiffOpts {
  activeDiffPath: string | null
  activeFilePath: string | null
  activeFileContent: string | null
  projectName: string
  worktree?: string | null
  gitData: unknown
  compareBase?: string | null
  compareHead?: string | null
}

export function useWorkspaceDiff(opts: UseWorkspaceDiffOpts) {
  const {
    activeDiffPath, activeFilePath, activeFileContent,
    projectName, worktree, gitData, compareBase, compareHead,
  } = opts

  // A second edit of the same lines leaves the git status, and so `gitData`, as it was.
  const signal = useSignalCount('git', { project: projectName, worktree: worktree ?? null })

  // One diff and one baseline, each with the key that it belongs to.
  const [diff, setDiff] = useState<(DiffState & { key: string }) | null>(null)
  const [baseline, setBaseline] = useState<{ key: string; content: string; exists: boolean } | null>(null)

  // With the worktree and the refs: the same path has another diff in each of them.
  const activeDiffCacheKey = activeDiffPath
    ? `${worktree ?? ''}:${compareBase && compareHead ? `${compareBase}:${compareHead}:` : ''}${activeDiffPath}`
    : null

  const editorBaselineKey = activeFilePath
    ? `${projectName}:${worktree ?? ''}:${activeFilePath}`
    : null
  const activeFileContentReady = activeFileContent != null

  // The old diff stays until the new one is here, so that "Loading..." does not flash.
  useEffect(() => {
    if (!activeDiffCacheKey || !activeDiffPath) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDiff(null)
      return
    }
    const key = activeDiffCacheKey
    setDiff(prev => prev?.key === key && (prev.parsed || prev.loading) ? prev : { key, raw: null, parsed: null, loading: true })
  }, [activeDiffCacheKey, activeDiffPath, gitData, signal])

  useSteadyLoad(activeDiffCacheKey && `${projectName}:${activeDiffCacheKey}`, async isCurrent => {
    const key = activeDiffCacheKey!
    try {
      const raw = await fetchGitDiff(projectName, activeDiffPath!, compareBase ?? undefined, compareHead ?? undefined, worktree)
      if (!isCurrent()) return
      // An equal answer renders nothing.
      setDiff(prev => prev?.raw === raw ? prev : { key, raw, parsed: parseDiff(raw, activeDiffPath!), loading: false })
    } catch {
      if (isCurrent()) setDiff(prev => prev && { ...prev, loading: false })
    }
  }, gitData, signal)

  // Against HEAD and from the buffer, so that saved and unsaved edits use the same lines.
  useEffect(() => {
    if (!activeFilePath || !editorBaselineKey || !activeFileContentReady) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBaseline(prev => prev?.key === editorBaselineKey ? prev : null)
  }, [activeFilePath, activeFileContentReady, editorBaselineKey])

  useSteadyLoad(activeFileContentReady ? editorBaselineKey : null, async isCurrent => {
    try {
      const { content, exists } = await fetchGitBaseline(projectName, activeFilePath!, worktree)
      const next = { key: editorBaselineKey!, content, exists }
      if (isCurrent()) setBaseline(prev => keepEqual(prev, next))
    } catch { /* The last baseline stays until the next git signal. */ }
  }, gitData, signal)

  const activeDiff = diff?.key === activeDiffCacheKey ? diff : null

  const throttledContent = useThrottledValue(activeFileContent, EDITOR_DIFF_THROTTLE_MS, activeFilePath)
  const editorDiffHunks = useMemo<DiffHunk[]>(() => {
    if (!activeFilePath || throttledContent == null || baseline?.key !== editorBaselineKey) return []
    return buildEditorBufferDiff(activeFilePath, baseline.content, throttledContent, baseline.exists).hunks
  }, [activeFilePath, throttledContent, editorBaselineKey, baseline])

  return { activeDiff, editorDiffHunks }
}
