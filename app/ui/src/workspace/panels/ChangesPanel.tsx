import { useEffect, useRef, type ReactNode } from 'react'
import { GitCompareArrows } from 'lucide-react'
import { GitChangeItem } from '../WorkspaceSidebar'
import { CompareRefPicker } from '../CompareRefPicker'
import { SectionRefreshButton } from '../SectionHeader'
import { ListSkeleton } from '../ListSkeleton'
import { fetchGitCompare } from '../../hooks/useApi'
import { useSignalCount } from '../../hooks/useSSE'
import { errorText } from '../../lib/apiError'
import type { GitChange } from '../../types'
import {
  useWorkspaceEnv, useWorkspaceDataContext, useWorkspaceSelection, useWorkspaceCommands,
} from '../context'
import { diffTabId } from '../../hooks/workspaceTypes'
import { baseOf, compareKey, setCompare, useCompareState } from '../compareState'
import { PANEL_META } from '../panelMeta'
import type { PanelDefinition, PanelHeaderSlots } from '../panelRegistry'

async function loadCompare(
  key: string, projectName: string, base: string | null, head: string,
  worktree: string | null | undefined, signal?: AbortSignal,
): Promise<void> {
  if (!projectName) return
  const resultKey = `${base}:${head}`
  try {
    const result = await fetchGitCompare(projectName, base, head, worktree)
    if (!signal?.aborted) setCompare(key, { result: { ...result, key: resultKey } })
  } catch (e) {
    if (!signal?.aborted) setCompare(key, { result: { files: [], stats: { added: 0, deleted: 0 }, key: resultKey, error: errorText(e) } })
  }
}

// eslint-disable-next-line react-refresh/only-export-components
function ChangesPanelBody() {
  const env = useWorkspaceEnv()
  const { git } = useWorkspaceDataContext()
  const { activeEditorTabId } = useWorkspaceSelection()
  const { openDiff, openDiffTabId, expandFolderInFiles } = useWorkspaceCommands()
  const { name: projectName, worktree } = env.project
  const { isMobile } = env.viewport
  const key = compareKey(projectName, worktree)
  const compare = useCompareState(key)
  const { mode, base, head, result, reveal } = compare
  const shownBase = baseOf(compare)

  const compareFiles = result?.files ?? []
  const compareLoading = mode && result?.key !== `${base}:${head}`

  // On a phone the section can be below the screen.
  const topRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!reveal) return
    if (isMobile) topRef.current?.parentElement?.parentElement?.scrollIntoView({ block: 'start' })
    setCompare(key, { reveal: false })
  }, [reveal, isMobile, key])

  // A merge or a commit can change the comparison and leave the git status equal.
  const signal = useSignalCount('git', { project: projectName, worktree: worktree ?? null })
  useEffect(() => {
    if (!mode || !projectName) return
    const controller = new AbortController()
    void loadCompare(key, projectName, base, head, worktree, controller.signal)
    return () => controller.abort()
  }, [mode, base, head, projectName, worktree, key, git.changes, signal])

  const row = (c: GitChange, refs?: [base: string, compare: string]) => {
    const isDir = c.path.endsWith('/')
    const tabId = diffTabId(c.path, ...refs ?? [])
    const open = (preview: boolean) => (refs ? openDiffTabId(tabId, { preview }) : openDiff(c.path, { preview }))
    return (
      <GitChangeItem key={c.path} change={c}
        isActive={!isDir && activeEditorTabId === tabId}
        onActivate={isDir ? () => expandFolderInFiles(c.path.slice(0, -1)) : () => open(true)}
        onOpenPinned={isDir ? undefined : () => open(false)}
      />
    )
  }

  if (mode) {
    return (
      <>
        <div ref={topRef} />
        <CompareRefPicker
          base={shownBase}
          compare={head}
          onChange={(b, c) => setCompare(key, { base: b, head: c })}
          projectName={projectName}
          worktree={worktree}
        />
        {compareLoading && <ListSkeleton />}
        {!compareLoading && compareFiles.map(c => row(c, [shownBase, head]))}
        {!compareLoading && result?.error && (
          <p role="alert" className="px-3 py-4 text-ui-sm" style={{ color: 'var(--sol-status-error)' }}>Cannot compare: {result.error}</p>
        )}
        {!compareLoading && !result?.error && compareFiles.length === 0 && (
          <div className="flex flex-col items-center py-4 gap-1">
            <span className="text-ui-sm font-medium" style={{ color: 'var(--sol-text)' }}>No differences</span>
            <span className="text-ui-xs" style={{ color: 'var(--sol-text-faint)' }}>{head} changed nothing since {shownBase}</span>
          </div>
        )}
      </>
    )
  }

  return (
    <>
      <div ref={topRef} />
      {git.changes.map(c => row(c))}
      {git.changes.length === 0 && (git.loading ? <ListSkeleton /> : git.error || git.stale || git.noRepo ? (
        <p className="py-4 text-center text-ui-sm" style={{ color: 'var(--sol-text)' }}>
          {git.noRepo ? 'Not a git repository' : 'Cannot read the changes'}
        </p>
      ) : (
        <div className="flex flex-col items-center py-4 gap-1">
          <span className="text-ui-sm font-medium" style={{ color: 'var(--sol-text)' }}>No changes</span>
          <span className="text-ui-xs" style={{ color: 'var(--sol-text-faint)' }}>Working tree is clean</span>
        </div>
      ))}
    </>
  )
}

function useChangesHeader(): PanelHeaderSlots {
  const env = useWorkspaceEnv()
  const { git } = useWorkspaceDataContext()
  const { name: projectName, worktree } = env.project
  const key = compareKey(projectName, worktree)
  const { mode, base, head, result } = useCompareState(key)

  const compareFiles = result?.files ?? []
  const rawStats = mode ? result?.stats : git.stats
  const stats: ReactNode = rawStats && (rawStats.added > 0 || rawStats.deleted > 0) ? (
    <span className="flex items-center gap-1 text-ui-xs font-semibold mr-1" style={{ letterSpacing: '-0.01em' }}>
      {rawStats.added > 0 && <span style={{ color: 'var(--sol-green)' }}>+{rawStats.added}</span>}
      {rawStats.deleted > 0 && <span style={{ color: 'var(--sol-red)' }}>-{rawStats.deleted}</span>}
    </span>
  ) : undefined

  const handleRefresh = () => (
    mode ? loadCompare(key, projectName, base, head, worktree) : git.refresh()
  )

  const actions = (
    <div className="flex gap-0.5 items-center">
      <button
        type="button"
        onClick={() => setCompare(key, { mode: !mode, roomy: false })}
        className="section-header-icon-btn"
        title={mode ? 'Exit compare mode' : 'Compare refs'}
        aria-label={mode ? 'Exit compare mode' : 'Compare refs'}
        aria-pressed={mode}
      >
        <GitCompareArrows />
      </button>
      <SectionRefreshButton onClick={handleRefresh} title={mode ? 'Refresh compare' : 'Refresh changes'} />
    </div>
  )

  return {
    title: mode ? 'Compare' : (git.stale ? 'Changes (stale)' : 'Changes'),
    badge: mode ? (compareFiles.length || undefined) : (git.changes.length || undefined),
    stats,
    actions,
  }
}

export const changesPanelDef: PanelDefinition = {
  ...PANEL_META.changes,
  Component: ChangesPanelBody,
  useHeader: useChangesHeader,
}
