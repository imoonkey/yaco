import { useState, useEffect, useMemo } from 'react'
import { fetchGitBaseline, fetchGitDiff } from '../hooks/useApi'
import { buildEditorBufferDiff } from '../lib/editorBufferDiff'
import { parseDiff, type DiffHunk, type ParsedFileDiff } from '../lib/parseDiff'
import { useThrottledValue } from '../hooks/useThrottledValue'

// The editor gutter recomputes from the live buffer; throttle that input so a large
// document isn't re-diffed on every keystroke (the diff-TAB path is unaffected — it
// keys off the diff tab id + git state, not the live buffer). Matches the preview.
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
  gitData: unknown // used as dependency trigger for re-fetch
  compareBase?: string | null
  compareHead?: string | null
}

export function useWorkspaceDiff(opts: UseWorkspaceDiffOpts) {
  const {
    activeDiffPath, activeFilePath, activeFileContent,
    projectName, worktree, gitData, compareBase, compareHead,
  } = opts

  // One diff and one baseline, each with the key that it belongs to.
  const [diff, setDiff] = useState<(DiffState & { key: string }) | null>(null)
  const [baseline, setBaseline] = useState<{ key: string; content: string; exists: boolean } | null>(null)

  // The key includes the worktree (so a switch re-points to that worktree's diff
  // instead of showing the previous one — and never collides across worktrees on the
  // same path) and the refs when present (so switching refs triggers a re-fetch).
  const activeDiffCacheKey = activeDiffPath
    ? `${worktree ?? ''}:${compareBase && compareHead ? `${compareBase}:${compareHead}:` : ''}${activeDiffPath}`
    : null

  const editorBaselineKey = activeFilePath
    ? `${projectName}:${worktree ?? ''}:${activeFilePath}`
    : null
  const activeFileContentReady = activeFileContent != null

  // Fetch the diff of the active path. Re-runs on gitData change to pick up new git
  // state, but keeps stale data visible until the fetch completes (no flash to
  // "Loading...").
  useEffect(() => {
    if (!activeDiffCacheKey || !activeDiffPath) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDiff(null)
      return
    }
    const key = activeDiffCacheKey
    const controller = new AbortController()
    setDiff(prev => prev?.key === key && (prev.parsed || prev.loading) ? prev : { key, raw: null, parsed: null, loading: true })

    fetchGitDiff(projectName, activeDiffPath, compareBase ?? undefined, compareHead ?? undefined, worktree)
      .then(raw => {
        if (controller.signal.aborted) return
        // An equal answer renders nothing.
        setDiff(prev => prev?.raw === raw ? prev : { key, raw, parsed: parseDiff(raw, activeDiffPath), loading: false })
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setDiff(prev => prev && { ...prev, loading: false })
      })

    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDiffCacheKey, projectName, worktree, gitData, compareBase, compareHead])

  // Fetch the HEAD baseline for the active editor file. The editor gutter is
  // computed from current buffer content vs this baseline, so unsaved edits and
  // saved working-tree edits use the same visible coordinate system.
  useEffect(() => {
    if (!activeFilePath || !editorBaselineKey || !activeFileContentReady) return
    const controller = new AbortController()
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBaseline(prev => prev?.key === editorBaselineKey ? prev : null)
    fetchGitBaseline(projectName, activeFilePath, worktree)
      .then(({ content, exists }) => {
        if (!controller.signal.aborted) setBaseline({ key: editorBaselineKey, content, exists })
      })
      .catch(() => {}) // The last baseline stays until the next git signal.
    return () => controller.abort()
  }, [activeFilePath, activeFileContentReady, editorBaselineKey, projectName, worktree, gitData])

  const activeDiff = diff?.key === activeDiffCacheKey ? diff : null

  // Editor gutter consumes this. The buffer content is throttled so a large file is
  // re-diffed at most ~8/s while typing, not per keystroke; the live `draft` (and
  // every save/sync path) is unchanged. A null buffer is passed through untouched so
  // the "no content yet" guard still fires immediately.
  const throttledContent = useThrottledValue(activeFileContent, EDITOR_DIFF_THROTTLE_MS, activeFilePath)
  const editorDiffHunks = useMemo<DiffHunk[]>(() => {
    if (!activeFilePath || throttledContent == null || baseline?.key !== editorBaselineKey) return []
    return buildEditorBufferDiff(activeFilePath, baseline.content, throttledContent, baseline.exists).hunks
  }, [activeFilePath, throttledContent, editorBaselineKey, baseline])

  return { activeDiff, editorDiffHunks }
}
