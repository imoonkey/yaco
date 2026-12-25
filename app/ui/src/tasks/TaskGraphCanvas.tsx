import { memo } from 'react'
import { TaskGraphEdges } from './TaskGraphEdges'
import { TaskGraphRows, type TaskRowsProps } from './TaskGraphRows'
import { edgesInWindow } from './rowWindow'

export const TaskGraphCanvas = memo(function TaskGraphCanvas(props: TaskRowsProps) {
  const { layout, rows, highlight } = props
  return (
    <svg className="block" width={layout.bounds.width} height={layout.bounds.height}>
      <TaskGraphRows {...props} edges={<TaskGraphEdges edges={edgesInWindow(layout, rows)} highlight={highlight} />} />
    </svg>
  )
})
