// @vitest-environment jsdom
// TaskGraphPanel isolation test — render the panel inside a MOCK workspace
// provider and assert it reproduces today's desktop tasks pane: the editor-bg
// container chrome (unframed — no shared section header), the task-surface focus
// handler (onMouseDown → setFocusTarget), and the exact prop wiring into the lazy
// TaskScreen (projectName / activeSession / agentLooks / openFile /
// openTerminalForSession + tasks-file open derived from openFile).
//
// Helpers are uniquely prefixed (TaskGraphPanel*) so this file never collides with
// the other six panels that share panels/__tests__/.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { TaskGraphPanel, taskGraphPanelDef } from '../TaskGraphPanel'
import type { StartOptions } from '../../useWorkspaceSessions'
import type { AgentLooks } from '../../../tasks/agentLook'
import { TASKS_FILE_PATH } from '../../../hooks/useTaskGraph'
import {
  WorkspaceCommandsContext,
  WorkspaceDataContext,
  WorkspaceEnvContext,
  WorkspaceSelectionContext,
  type WorkspaceCommands,
  type WorkspaceData,
  type WorkspaceEnv,
  type WorkspaceSelection,
} from '../../context'

// Stub the heavy task module: capture the props the panel passes so we can assert
// the wiring without loading the real task graph / SSE / network.
type TaskScreenProps = {
  projectName: string
  onOpenTasksFile?: () => void
  onOpenFile?: (path: string) => void
  activeSession?: string | null
  agentLooks?: AgentLooks
  onOpenWorktree?: (slug: string) => void
  onOpenTerminal?: (handle: string) => void
  onStartAgent?: (provider: string, task: object) => Promise<void>
  attentionTaskIds?: { blocked: Set<string>; done: Set<string> }
}
let taskGraphPanelCapturedProps: TaskScreenProps | null = null

const toastError = vi.hoisted(() => vi.fn())
const attachToTask = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../../../hooks/useApi', async (original) => ({ ...await original<object>(), attachToTask }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('../../../tasks/TaskScreen', () => ({
  TaskScreen: (props: TaskScreenProps) => {
    taskGraphPanelCapturedProps = props
    return (
      <div data-testid="task-graph-panel-screen">
        project:{props.projectName} session:{props.activeSession}
      </div>
    )
  },
}))

const taskGraphPanelOpenFile = vi.fn<(path: string) => void>()
const taskGraphPanelOpenTerminal = vi.fn<(handle: string) => void>()
const taskGraphPanelSetFocusTarget = vi.fn<(target: string) => void>()
const taskGraphPanelSelectWorktree = vi.fn<(id: string | null) => void>()
const taskGraphPanelSetFilesMode = vi.fn<(mode: string) => void>()
const taskGraphPanelSetMobilePane = vi.fn<(pane: string) => void>()

const taskGraphPanelAttentionTaskIds = { blocked: new Set(['T2']), done: new Set(['T7']) }

const taskGraphPanelEnv = {
  project: { name: 'demo', path: '/demo', effectivePath: '/demo' },
  attentionTaskIds: taskGraphPanelAttentionTaskIds,
  worktrees: [{ id: '/demo/fix' }, { id: '/demo/.yaco/worktrees/my-fix' }, { id: '/demo/.yaco/worktrees/fix' }],
  selectWorktree: taskGraphPanelSelectWorktree,
} as unknown as WorkspaceEnv

const taskGraphPanelSelection = {
  activeSession: 'sess-active',
} as unknown as WorkspaceSelection

const startSession = vi.fn(async (_provider: string, options: StartOptions) => options.onNamed?.('claude-new'))
const taskGraphPanelData = (sessionsLoaded = true) => ({
  sessionsLoaded,
  sessions: {
    startSession,
    projectSessions: [{ name: 'handle-live', status: 'processing' }, { name: 'handle-done', status: 'idle' }],
    getSessionWait: (name: string) => (name === 'handle-done' ? { kind: 'ready' } : undefined),
  },
}) as unknown as WorkspaceData

const taskGraphPanelCommands = {
  openFile: taskGraphPanelOpenFile,
  clickSession: taskGraphPanelOpenTerminal,
  setFocusTarget: taskGraphPanelSetFocusTarget,
  setFilesMode: taskGraphPanelSetFilesMode,
  actions: { setMobilePane: taskGraphPanelSetMobilePane },
} as unknown as WorkspaceCommands

const taskGraphPanelTree = (ui: ReactNode, data = taskGraphPanelData()) => (
    <WorkspaceEnvContext.Provider value={taskGraphPanelEnv}>
      <WorkspaceDataContext.Provider value={data}>
        <WorkspaceSelectionContext.Provider value={taskGraphPanelSelection}>
          <WorkspaceCommandsContext.Provider value={taskGraphPanelCommands}>
            {ui}
          </WorkspaceCommandsContext.Provider>
        </WorkspaceSelectionContext.Provider>
      </WorkspaceDataContext.Provider>
    </WorkspaceEnvContext.Provider>
)
const renderTaskGraphPanel = (ui: ReactNode, data?: WorkspaceData) => render(taskGraphPanelTree(ui, data))

afterEach(() => {
  cleanup()
  taskGraphPanelCapturedProps = null
  taskGraphPanelOpenFile.mockReset()
  taskGraphPanelOpenTerminal.mockReset()
  taskGraphPanelSetFocusTarget.mockReset()
})
beforeEach(() => {
  taskGraphPanelCapturedProps = null
})

describe('TaskGraphPanel — container chrome (unframed desktop tasks pane)', () => {
  it('renders the editor-bg flex column with no shared section header', async () => {
    const { container } = renderTaskGraphPanel(<TaskGraphPanel />)
    await screen.findByTestId('task-graph-panel-screen')

    const root = container.firstElementChild as HTMLElement
    expect(root.className).toBe('flex-1 flex flex-col overflow-hidden min-w-0')
    expect(root.style.backgroundColor).toBe('var(--sol-editor-bg)')
    // Unframed: the panel never draws PanelFrame's section header.
    expect(container.querySelector('.section-header-bar')).toBeNull()
  })

  it('focuses the surface on mouse-down (onMouseDown → setFocusTarget("tasks"))', async () => {
    const { container } = renderTaskGraphPanel(<TaskGraphPanel />)
    await screen.findByTestId('task-graph-panel-screen')

    const root = container.firstElementChild as HTMLElement
    fireEvent.mouseDown(root)
    expect(taskGraphPanelSetFocusTarget).toHaveBeenCalledWith('tasks')
  })
})

describe('TaskGraphPanel — prop wiring into the lazy TaskScreen', () => {
  it('passes projectName, activeSession, and the attention from the contexts', async () => {
    renderTaskGraphPanel(<TaskGraphPanel />)
    const body = await screen.findByTestId('task-graph-panel-screen')

    expect(body.textContent).toContain('project:demo')
    expect(body.textContent).toContain('session:sess-active')
    expect(taskGraphPanelCapturedProps?.projectName).toBe('demo')
    expect(taskGraphPanelCapturedProps?.activeSession).toBe('sess-active')
    // Attention task-chip sets flow from env straight through.
    expect(taskGraphPanelCapturedProps?.attentionTaskIds).toBe(taskGraphPanelAttentionTaskIds)
  })

  it('gives the look of each session, and the same map until a look changes', async () => {
    const { rerender } = renderTaskGraphPanel(<TaskGraphPanel />)
    await screen.findByTestId('task-graph-panel-screen')
    const looks = taskGraphPanelCapturedProps?.agentLooks
    expect([...looks!].map(([name, { kind }]) => [name, kind])).toEqual([['handle-live', 'works'], ['handle-done', 'your-turn']])
    rerender(taskGraphPanelTree(<TaskGraphPanel />))
    expect(taskGraphPanelCapturedProps?.agentLooks).toBe(looks)
    rerender(taskGraphPanelTree(<TaskGraphPanel />, taskGraphPanelData(false)))
    expect(taskGraphPanelCapturedProps?.agentLooks).toBeNull()
  })

  it('opens the worktree of the slug, and says when it is gone', async () => {
    renderTaskGraphPanel(<TaskGraphPanel />)
    await screen.findByTestId('task-graph-panel-screen')
    taskGraphPanelCapturedProps?.onOpenWorktree?.('gone')
    expect(toastError).toHaveBeenCalled()
    expect(taskGraphPanelSelectWorktree).not.toHaveBeenCalled()
    taskGraphPanelCapturedProps?.onOpenWorktree?.('fix')
    expect(taskGraphPanelSelectWorktree).toHaveBeenCalledWith('/demo/.yaco/worktrees/fix')
    expect(taskGraphPanelSetFilesMode).toHaveBeenCalledWith('tree')
    expect(taskGraphPanelSetMobilePane).toHaveBeenCalledWith('files', 'tasks')
  })

  it.each([
    ['its worktree', { worktree: 'fix', worktreeStatus: { active: true } }, '/demo/.yaco/worktrees/fix'],
    ['the main folder without one', { worktree: 'fix' }, undefined],
  ])('starts an agent on a task in %s, and links it', async (_where, over, cwd) => {
    renderTaskGraphPanel(<TaskGraphPanel />)
    await screen.findByTestId('task-graph-panel-screen')
    attachToTask.mockRejectedValueOnce(new Error('locked'))
    await taskGraphPanelCapturedProps?.onStartAgent?.('claude', { id: 'T1', ...over })
    expect(startSession).toHaveBeenLastCalledWith('claude', expect.objectContaining({ cwd, prompt: expect.stringContaining('yaco task get T1') }))
    expect(attachToTask).toHaveBeenLastCalledWith('demo', 'T1', 'claude-new')
    await vi.waitFor(() => expect(toastError).toHaveBeenLastCalledWith(expect.stringContaining('link claude-new to the task'), expect.anything()))
  })

  it('wires onOpenFile and onOpenTerminal straight to the commands surface', async () => {
    renderTaskGraphPanel(<TaskGraphPanel />)
    await screen.findByTestId('task-graph-panel-screen')

    taskGraphPanelCapturedProps?.onOpenFile?.('src/foo.ts')
    expect(taskGraphPanelOpenFile).toHaveBeenCalledWith('src/foo.ts')

    taskGraphPanelCapturedProps?.onOpenTerminal?.('handle-live')
    expect(taskGraphPanelOpenTerminal).toHaveBeenCalledWith('handle-live')
  })

  it('derives onOpenTasksFile as openFile(TASKS_FILE_PATH)', async () => {
    renderTaskGraphPanel(<TaskGraphPanel />)
    await screen.findByTestId('task-graph-panel-screen')

    taskGraphPanelCapturedProps?.onOpenTasksFile?.()
    expect(taskGraphPanelOpenFile).toHaveBeenCalledWith(TASKS_FILE_PATH)
  })
})

describe('TaskGraphPanel — exported PanelDefinition', () => {
  it('registers as the unframed tasks panel with no framed header hook', () => {
    expect(taskGraphPanelDef.id).toBe('tasks')
    expect(taskGraphPanelDef.chrome).toBe('unframed')
    expect(taskGraphPanelDef.mobileDock).toBe('tasks')
    expect(taskGraphPanelDef.Component).toBe(TaskGraphPanel)
    expect(taskGraphPanelDef.useHeader).toBeUndefined()
    expect(taskGraphPanelDef.minSize.width).toBeGreaterThan(0)
    expect(taskGraphPanelDef.minSize.height).toBeGreaterThan(0)
  })
})
