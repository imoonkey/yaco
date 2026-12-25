// PanelFrame draws the header beside the body, so the two share no React state. The compare state
// is in this module: it survives a collapse, and each project and worktree starts without it.
import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { GitCompareArrows, X } from 'lucide-react'
import { GitChangeItem } from '../WorkspaceSidebar'
import { CompareRefPicker } from '../CompareRefPicker'
import { SectionRefreshButton } from '../SectionHeader'
import { ListSkeleton } from '../ListSkeleton'
import { fetchGitCompare } from '../../hooks/useApi'
import { errorText } from '../../lib/apiError'
import type { GitChange } from '../../types'
import {
  useWorkspaceEnv, useWorkspaceDataContext, useWorkspaceSelection, useWorkspaceCommands,
} from '../context'
import { PANEL_META } from '../panelMeta'
import type { PanelDefinition, PanelHeaderSlots } from '../panelRegistry'

type CompareResult = { files: GitChange[]; stats: { added: number; deleted: number }; key: string; error?: string }
type CompareState = { mode: boolean; base: string; head: string; result: CompareResult | null }
type CompareSlot = CompareState & { key: string }

const DEFAULT_COMPARE: CompareState = { mode: false, base: 'main', head: 'HEAD', result: null }

// Discarded when the key changes: a way back to a project must not show its old compare.
let compareSlot: CompareSlot | null = null
const compareListeners = new Set<() => void>()

function compareKey(projectName: string, worktree?: string | null): string {
  return `${projectName}:${worktree ?? ''}`
}

function readCompare(key: string): CompareState {
  return compareSlot && compareSlot.key === key ? compareSlot : DEFAULT_COMPARE
}

function setCompare(key: string, patch: Partial<CompareState>): void {
  const current = compareSlot && compareSlot.key === key ? compareSlot : { key, ...DEFAULT_COMPARE }
  compareSlot = { ...current, ...patch, key }
  compareListeners.forEach((listener) => listener())
}

function discardStaleCompare(key: string): void {
  if (compareSlot && compareSlot.key !== key) compareSlot = null
}

function subscribeCompare(listener: () => void): () => void {
  compareListeners.add(listener)
  return () => { compareListeners.delete(listener) }
}

function useCompareState(key: string): CompareState {
  useEffect(() => { discardStaleCompare(key) }, [key])
  return useSyncExternalStore(subscribeCompare, () => readCompare(key))
}

async function loadCompare(
  key: string, projectName: string, base: string, head: string,
  worktree: string | null | undefined, signal?: AbortSignal,
): Promise<void> {
  if (!projectName) return
  const resultKey = `${base}:${head}`
  try {
    const result = await fetchGitCompare(projectName, base, head, worktree)
    if (!signal?.aborted) setCompare(key, { result: { files: result.files, stats: result.stats, key: resultKey } })
  } catch (e) {
    if (!signal?.aborted) setCompare(key, { result: { files: [], stats: { added: 0, deleted: 0 }, key: resultKey, error: errorText(e) } })
  }
}

// eslint-disable-next-line react-refresh/only-export-components
function ChangesPanelBody() {
  const env = useWorkspaceEnv()
  const { git } = useWorkspaceDataContext()
  const { activeEditorTabId } = useWorkspaceSelection()
  const { openDiff, openDiffTabId, expandFolderInFiles, revealPathInFiles } = useWorkspaceCommands()
  const { name: projectName, worktree } = env.project
  const key = compareKey(projectName, worktree)
  const { mode, base, head, result } = useCompareState(key)

  const compareFiles = result?.files ?? []
  const compareLoading = mode && result?.key !== `${base}:${head}`

  useEffect(() => {
    if (!mode || !projectName) return
    const controller = new AbortController()
    void loadCompare(key, projectName, base, head, worktree, controller.signal)
    return () => controller.abort()
  }, [mode, base, head, projectName, worktree, key])

  if (mode) {
    return (
      <>
        <CompareRefPicker
          base={base}
          compare={head}
          onChange={(b, c) => setCompare(key, { base: b, head: c })}
          projectName={projectName}
          worktree={worktree}
        />
        {compareLoading && <ListSkeleton />}
        {!compareLoading && compareFiles.map((c) => {
          const tabId = `diff:${c.path}?base=${encodeURIComponent(base)}&compare=${encodeURIComponent(head)}`
          return (
            <GitChangeItem key={c.path} change={c}
              isActive={activeEditorTabId === tabId}
              onActivate={() => openDiffTabId(tabId)}
              onOpenPinned={() => openDiffTabId(tabId, { preview: false })}
              onPathClick={revealPathInFiles}
            />
          )
        })}
        {!compareLoading && result?.error && (
          <p role="alert" className="px-3 py-4 text-ui-sm" style={{ color: 'var(--sol-status-error)' }}>Cannot compare: {result.error}</p>
        )}
        {!compareLoading && !result?.error && compareFiles.length === 0 && (
          <div className="flex flex-col items-center py-4 gap-1">
            <span className="text-ui-sm font-medium" style={{ color: 'var(--sol-text)' }}>No differences</span>
            <span className="text-ui-xs" style={{ color: 'var(--sol-text-faint)' }}>These refs are identical</span>
          </div>
        )}
      </>
    )
  }

  return (
    <>
      {git.changes.map((c) => {
        const isDir = c.path.endsWith('/')
        return (
          <GitChangeItem key={c.path} change={c}
            isActive={!isDir && activeEditorTabId === `diff:${c.path}`}
            onActivate={isDir ? () => expandFolderInFiles(c.path.slice(0, -1)) : () => openDiff(c.path)}
            onOpenPinned={isDir ? undefined : () => openDiff(c.path, { preview: false })}
            onPathClick={isDir ? expandFolderInFiles : revealPathInFiles}
          />
        )
      })}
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
        onClick={() => setCompare(key, { mode: !mode })}
        className="section-header-icon-btn"
        title={mode ? 'Exit compare mode' : 'Compare refs'}
        aria-label={mode ? 'Exit compare mode' : 'Compare refs'}
        aria-pressed={mode}
      >
        <GitCompareArrows />
      </button>
      {mode && (
        <button
          type="button"
          onClick={() => setCompare(key, { mode: false })}
          className="section-header-icon-btn"
          title="Exit compare mode"
          aria-label="Exit compare mode"
        >
          <X />
        </button>
      )}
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
