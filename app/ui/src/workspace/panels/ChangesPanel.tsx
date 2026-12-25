import { useEffect, useRef, type ReactNode } from 'react'
import { GitCompareArrows } from 'lucide-react'
import { GitChangeItem } from '../WorkspaceSidebar'
import { CompareRefPicker } from '../CompareRefPicker'
import { CommitList } from '../CommitList'
import { SectionRefreshButton } from '../SectionHeader'
import { ListSkeleton } from '../ListSkeleton'
import { fetchGitCompare } from '../../hooks/useApi'
import { useSignalCount } from '../../hooks/useSSE'
import { useSteadyLoad } from '../../hooks/useSteadyLoad'
import { errorText } from '../../lib/apiError'
import type { GitChange } from '../../types'
import {
  useWorkspaceEnv, useWorkspaceDataContext, useWorkspaceSelection, useWorkspaceCommands,
} from '../context'
import { diffTabId } from '../../hooks/workspaceTypes'
import { baseOf, compareKey, parentOf, refsKey, setCompare, shownOf, useCompareState, type CompareResult } from '../compareState'
import { PANEL_META } from '../panelMeta'
import type { PanelDefinition, PanelHeaderSlots } from '../panelRegistry'

async function readCompare(
  projectName: string, base: string | null, head: string, worktree: string | null | undefined, key: string,
): Promise<CompareResult> {
  try {
    return { ...await fetchGitCompare(projectName, base, head, worktree), key }
  } catch (e) {
    return { files: [], stats: { added: 0, deleted: 0 }, commits: [], key, error: errorText(e) }
  }
}

async function loadCommit(
  key: string, projectName: string, commit: string, worktree: string | null | undefined, isCurrent = () => true,
): Promise<void> {
  const ofCommit = await readCompare(projectName, parentOf(commit), commit, worktree, commit)
  if (isCurrent()) setCompare(key, { ofCommit })
}

async function loadCompare(
  key: string, projectName: string, base: string | null, head: string,
  worktree: string | null | undefined, isCurrent = () => true,
): Promise<void> {
  if (!projectName) return
  const result = await readCompare(projectName, base, head, worktree, refsKey(base, head))
  if (isCurrent()) setCompare(key, { result })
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
  const { mode, base, head, reveal } = compare
  const { commits, commit, result: shown } = shownOf(compare)
  const shownBase = baseOf(compare)
  const refs: [base: string, compare: string] = commit ? [parentOf(commit), commit] : [shownBase, head]

  const compareFiles = shown?.files ?? []
  const compareLoading = mode && !shown

  // On a phone the section can be below the screen.
  const topRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!reveal) return
    if (isMobile) topRef.current?.parentElement?.parentElement?.scrollIntoView({ block: 'start' })
    setCompare(key, { reveal: false })
  }, [reveal, isMobile, key])

  // A merge or a commit can change the comparison and leave the git status equal.
  const signal = useSignalCount('git', { project: projectName, worktree: worktree ?? null })
  useSteadyLoad(
    mode && projectName ? `${key}:${base}:${head}` : null,
    isCurrent => loadCompare(key, projectName, base, head, worktree, isCurrent), git.changes, signal,
  )
  useSteadyLoad(mode && commit ? `${key}:${commit}` : null, isCurrent => loadCommit(key, projectName, commit!, worktree, isCurrent), null)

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
          onChange={(b, c) => setCompare(key, { base: b, head: c, commit: null })}
          projectName={projectName}
          worktree={worktree}
        />
        <CommitList key={`${key}:${shownBase}:${head}`} commits={commits} chosen={commit} onChoose={hash => setCompare(key, { commit: hash })} />
        {compareLoading && <ListSkeleton />}
        {!compareLoading && compareFiles.map(c => row(c, refs))}
        {!compareLoading && shown?.error && (
          <p role="alert" className="px-3 py-4 text-ui-sm" style={{ color: 'var(--sol-status-error)' }}>Cannot compare: {shown.error}</p>
        )}
        {!compareLoading && !shown?.error && compareFiles.length === 0 && (
          <div className="flex flex-col items-center py-4 gap-1">
            <span className="text-ui-sm font-medium" style={{ color: 'var(--sol-text)' }}>No differences</span>
            <span className="text-ui-xs" style={{ color: 'var(--sol-text-faint)' }}>{refs[1]} changed nothing since {refs[0]}</span>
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
  const compare = useCompareState(key)
  const { mode, base, head } = compare
  const { commit, result } = shownOf(compare)

  const compareFiles = result?.files ?? []
  const rawStats = mode ? result?.stats : git.stats
  const stats: ReactNode = rawStats && (rawStats.added > 0 || rawStats.deleted > 0) ? (
    <span className="flex items-center gap-1 text-ui-xs font-semibold mr-1" style={{ letterSpacing: '-0.01em' }}>
      {rawStats.added > 0 && <span style={{ color: 'var(--sol-green)' }}>+{rawStats.added}</span>}
      {rawStats.deleted > 0 && <span style={{ color: 'var(--sol-red)' }}>-{rawStats.deleted}</span>}
    </span>
  ) : undefined

  const handleRefresh = async () => {
    if (!mode) return git.refresh()
    await Promise.all([loadCompare(key, projectName, base, head, worktree), commit && loadCommit(key, projectName, commit, worktree)])
  }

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
