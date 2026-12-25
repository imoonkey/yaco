import { Suspense, useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import { TASKS_FILE_PATH } from '../../hooks/useTaskGraph'
import { attachToTask } from '../../hooks/useApi'
import { toastFailure } from '../../lib/write'
import type { TaskV2 } from '../../tasks/model/taskModel'
import { agentLook, type AgentLook, type AgentLooks } from '../../tasks/agentLook'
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
  const { projectSessions, getSessionWait } = data.sessions
  // By its text: the sessions change often, and the rows render again only for a new look.
  const looksText = data.sessionsLoaded
    ? JSON.stringify(projectSessions.map(session => [session.name, agentLook(session, getSessionWait(session.name))]))
    : null
  const agentLooks = useMemo<AgentLooks>(() => looksText === null ? null : new Map(JSON.parse(looksText) as [string, AgentLook][]), [looksText])
  const openFile = commands.openFile
  const { setFocusTarget } = commands
  const { setFilesMode, actions: { setMobilePane } } = commands
  const { worktrees, selectWorktree } = env

  const handleOpenWorktree = useCallback((slug: string) => {
    const worktree = worktrees.find(({ id }) => id.endsWith(`/.yaco/worktrees/${slug}`))
    if (!worktree) {
      toast.error(`The worktree "${slug}" is not in the list of this project`)
      return
    }
    selectWorktree(worktree.id)
    setFilesMode('tree')
    setMobilePane('files', 'tasks')
  }, [worktrees, selectWorktree, setFilesMode, setMobilePane])

  const { startSession } = data.sessions
  const projectPath = env.project.path
  const handleStartAgent = useCallback(async (provider: string, task: TaskV2) => {
    const name = await startSession(provider, {
      cwd: task.worktreeStatus?.active ? `${projectPath}/.yaco/worktrees/${task.worktree}` : undefined,
      prompt: `Do the task "${task.id}" of this project. Read it with: yaco task get ${task.id}`,
    })
    if (!name) return
    await attachToTask(projectName, task.id, name).catch(e => toastFailure(`link ${name} to the task`, e))
  }, [startSession, projectPath, projectName])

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
          agentLooks={agentLooks}
          onOpenTerminal={commands.clickSession}
          onStartAgent={handleStartAgent}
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
