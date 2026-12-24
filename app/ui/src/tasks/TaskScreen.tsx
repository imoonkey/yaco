import { useCallback, useEffect, useRef, useState } from 'react'
import { useTaskData } from './hooks/useTaskData'
import { TaskGraphScreen, type TaskGraphHandle } from './TaskGraphScreen'
import { TaskDetailPanel } from './TaskDetailPanel'
import { keepTaskPlace, taskPlace } from './taskPlaces'
import { useResize } from '../workspace/useResize'
import type { AttentionTaskIds } from '../hooks/useAttention'

interface TaskScreenProps {
  projectName: string
  onOpenTasksFile?: () => void
  onOpenFile?: (path: string) => void
  // Active terminal session handle — highlights linked task nodes and marks the
  // matching handle in the detail panel. Empty/absent means no attached terminal.
  activeSession?: string | null
  // Live session handles for this project — a linked handle is clickable only when live.
  liveSessionHandles?: Set<string>
  // Open the existing terminal surface for a live session handle.
  onOpenTerminal?: (handle: string) => void
  // Attention task chips (blocked / done task ids) for the active project.
  attentionTaskIds?: AttentionTaskIds
}

/**
 * Single task workspace shell: one graph workspace (with its toolbar owning layout,
 * workset, state, and search) plus the detail panel for the selected task. No
 * Board/List/Graph/Archive pane switching — workset is a filter, not a separate view.
 */
export function TaskScreen({ projectName, onOpenTasksFile, onOpenFile, activeSession, liveSessionHandles, onOpenTerminal, attentionTaskIds }: TaskScreenProps) {
  const { tasks, updateTask } = useTaskData(projectName)
  const rootRef = useRef<HTMLDivElement>(null)
  const graphRef = useRef<TaskGraphHandle>(null)
  const [selectedTaskId, setSelectedTaskId] = useState(() => taskPlace(projectName).selected)
  const [openTaskId, setOpenTaskId] = useState(() => taskPlace(projectName).open)
  useEffect(() => {
    keepTaskPlace(projectName, { selected: selectedTaskId, open: openTaskId })
  }, [projectName, selectedTaskId, openTaskId])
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
        activeSession={activeSession}
        attentionTaskIds={attentionTaskIds}
      />

      {openTask && (
        <TaskDetailPanel
          task={openTask}
          allTasks={tasks}
          onClose={handleCloseTask}
          onSelectTask={handleFollowLink}
          onOpenFile={onOpenFile}
          onOpenTerminal={onOpenTerminal}
          liveSessionHandles={liveSessionHandles}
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
