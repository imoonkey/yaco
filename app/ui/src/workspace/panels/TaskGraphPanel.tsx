import { Suspense, useCallback } from 'react'
import { TASKS_FILE_PATH } from '../../hooks/useTaskGraph'
import {
  useWorkspaceCommands,
  useWorkspaceDataContext,
  useWorkspaceEnv,
  useWorkspaceSelection,
} from '../context'
import { PANEL_META } from '../panelMeta'
import { LazyTaskScreen } from '../partsAhead'
import type { PanelDefinition } from '../panelRegistry'

const TaskScreenFallback = (
  <div className="flex items-center justify-center h-full" style={{ color: 'var(--sol-muted)' }}>
    <div className="loading-spinner" />
  </div>
)

export function TaskGraphPanel() {
  const env = useWorkspaceEnv()
  const selection = useWorkspaceSelection()
  const data = useWorkspaceDataContext()
  const commands = useWorkspaceCommands()

  const projectName = env.project.name
  const activeSession = selection.activeSession
  const liveSessionHandles = data.sessions.liveSessionHandles
  const openFile = commands.openFile
  const { setFocusTarget } = commands
  const { updateLayout, setMobilePane } = commands.actions
  const { worktrees, selectWorktree } = env

  const handleOpenWorktree = useCallback((slug: string) => {
    const worktree = worktrees.find(({ id }) => id.endsWith(`/${slug}`))
    if (!worktree) return
    selectWorktree(worktree.id)
    updateLayout({ showSidebar: true, showExplorer: true })
    setMobilePane('files')
  }, [worktrees, selectWorktree, updateLayout, setMobilePane])

  const handleOpenTasksFile = useCallback(() => openFile(TASKS_FILE_PATH), [openFile])
  // Voice and Cmd+W go by the focused kind: an old 'editor' focus would send both to the wrong
  // place.
  const handleFocus = useCallback(() => setFocusTarget('tasks'), [setFocusTarget])
  return (
    <div
      className="flex-1 flex flex-col overflow-hidden min-w-0"
      style={{ backgroundColor: 'var(--sol-editor-bg)' }}
      onMouseDown={handleFocus}
    >
      <Suspense fallback={TaskScreenFallback}>
        <LazyTaskScreen
          projectName={projectName}
          onOpenTasksFile={handleOpenTasksFile}
          onOpenFile={openFile}
          onOpenWorktree={handleOpenWorktree}
          activeSession={activeSession}
          liveSessionHandles={liveSessionHandles}
          onOpenTerminal={commands.clickSession}
          attentionTaskIds={env.attentionTaskIds}
        />
      </Suspense>
    </div>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export const taskGraphPanelDef: PanelDefinition = {
  ...PANEL_META.tasks,
  Component: TaskGraphPanel,
}
