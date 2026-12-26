import { useCallback, useEffect, useRef, useState } from 'react'
import { useTaskData } from './hooks/useTaskData'
import { TaskGraphScreen, type TaskGraphHandle } from './TaskGraphScreen'
import { TaskDetailPanel, type StartAgent } from './TaskDetailPanel'
import type { TaskV2 } from './model/taskModel'
import { keepTaskPlace, taskPlace } from './taskPlaces'
import { useResize } from '../workspace/useResize'
import type { AttentionTaskIds } from '../hooks/useAttention'
import type { AgentLooks } from './agentLook'

interface TaskScreenProps {
  projectName: string
  onOpenTasksFile?: () => void
  onOpenFile?: (path: string) => void
  onOpenWorktree?: (slug: string) => void
  activeSession?: string | null
  agentLooks?: AgentLooks
  onOpenTerminal?: (handle: string) => void
  onStartAgent?: StartAgent
  attentionTaskIds?: AttentionTaskIds
}

export function TaskScreen({ projectName, onOpenTasksFile, onOpenFile, onOpenWorktree, activeSession, agentLooks = null, onOpenTerminal, onStartAgent, attentionTaskIds }: TaskScreenProps) {
  const { tasks, updateTask, refresh } = useTaskData(projectName)
  const rootRef = useRef<HTMLDivElement>(null)
  const graphRef = useRef<TaskGraphHandle>(null)
  const [selectedTaskId, setSelectedTaskId] = useState(() => taskPlace(projectName).selected)
  const [openTaskId, setOpenTaskId] = useState(() => taskPlace(projectName).open)
  useEffect(() => {
    keepTaskPlace(projectName, { selected: selectedTaskId, open: openTaskId })
  }, [projectName, selectedTaskId, openTaskId])
  // Here and not in the panel, which can close and open again during a start.
  const [starting, setStarting] = useState<string[]>([])
  const startAgent = onStartAgent && (async (provider: string, task: TaskV2) => {
    setStarting(ids => [...ids, task.id])
    try { await onStartAgent(provider, task) } finally { setStarting(ids => ids.filter(id => id !== task.id)) }
  })
  const detailPane = useResize(380, 300, () => {
    const containerWidth = rootRef.current?.clientWidth ?? (typeof window === 'undefined' ? 1200 : window.innerWidth)
    return Math.max(300, containerWidth - 48)
  })

  const openTask = openTaskId ? tasks.get(openTaskId) ?? null : null

  const handleSelectTask = useCallback((id: string | null) => {
    setSelectedTaskId(id)
    if (id === null) {
      setOpenTaskId(null)
      return
    }
    setOpenTaskId(prev => prev ? id : prev)
  }, [])

  const handleOpenTask = useCallback((id: string) => {
    setSelectedTaskId(id)
    setOpenTaskId(id)
  }, [])
  const handleCloseTask = useCallback(() => setOpenTaskId(null), [])
  const handleFollowLink = useCallback((id: string) => graphRef.current?.navigate(id), [])

  return (
    <div ref={rootRef} data-task-screen className="relative h-full min-h-0 overflow-hidden">
      <TaskGraphScreen
        ref={graphRef}
        projectName={projectName}
        onOpenTasksFile={onOpenTasksFile}
        selection={selectedTaskId}
        onSelectTask={handleSelectTask}
        onOpenTask={handleOpenTask}
        onCloseTask={handleCloseTask}
        openTaskId={openTaskId}
        onRefreshTasks={refresh}
        activeSession={activeSession}
        agentLooks={agentLooks}
        attentionTaskIds={attentionTaskIds}
      />

      {openTask && (
        <TaskDetailPanel
          task={openTask}
          allTasks={tasks}
          onClose={handleCloseTask}
          onSelectTask={handleFollowLink}
          onOpenFile={onOpenFile}
          onOpenWorktree={onOpenWorktree}
          onOpenTerminal={onOpenTerminal}
          onStartAgent={startAgent}
          isStarting={starting.includes(openTask.id)}
          agentLooks={agentLooks}
          activeSession={activeSession}
          updateTask={updateTask}
          width={detailPane.size}
          isResizing={detailPane.isDragging}
          onResizeStart={detailPane.onMouseDown}
        />
      )}
    </div>
  )
}
