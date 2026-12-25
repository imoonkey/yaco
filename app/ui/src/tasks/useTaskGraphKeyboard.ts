import { useEffect } from 'react'
import type { TaskGraphModel, GraphLayout } from './taskGraphModel'
import type { Selection } from './taskGraphSelection'
import type { TaskGraphInteraction } from './useTaskGraphInteraction'
import { isGraphKey, isTaskScreenKey } from './taskKeys'

export function useTaskGraphKeyboard(
  graph: TaskGraphModel | null,
  displayLayout: GraphLayout | null,
  selection: Selection,
  collapsedTaskIds: Set<string>,
  interaction: Pick<TaskGraphInteraction, 'setSelection' | 'handleNavigate' | 'handleToggleCollapse' | 'handleCollapseAll' | 'handleExpandAll' | 'clearTooltip'>,
  onActivateTask: (id: string) => void,
) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!isTaskScreenKey(e)) return

      if (e.key === 'Escape') {
        interaction.setSelection(null)
        interaction.clearTooltip()
        return
      }

      if (!displayLayout) return
      const order = displayLayout.visibleOrder
      const goTo = (id: string | undefined) => { if (id) interaction.handleNavigate(id) }

      if (e.key === 'c' && !e.shiftKey && selection && graph?.tasks.get(selection)?.hasChildren) {
        interaction.handleToggleCollapse(selection)
        return
      }
      if (e.key === 'C' && e.shiftKey) {
        interaction.handleCollapseAll()
        return
      }
      if (e.key === 'E' && e.shiftKey) {
        interaction.handleExpandAll()
        return
      }

      if ((e.key === 'Enter' || e.key === ' ') && isGraphKey(e)) {
        const id = selection ?? (e.target as Element).getAttribute('data-task-id')
        if (!id) return
        e.preventDefault()
        onActivateTask(id)
        return
      }

      if (e.key === 'Tab') {
        if (!isGraphKey(e)) return
        e.preventDefault()
        const last = order.length - 1
        const at = selection ? order.indexOf(selection) : -1
        if (e.shiftKey && selection) goTo(order[at <= 0 ? last : at - 1])
        else goTo(order[at === last ? 0 : at + 1])
        return
      }

      if (!selection || !graph) return

      const roots = order.filter(id => !graph.tasks.get(id)?.parent)
      const task = graph.tasks.get(selection)
      if (!task) return

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        const idx = order.indexOf(selection)
        if (idx === -1) return
        goTo(order[e.key === 'ArrowUp' ? idx - 1 : idx + 1])
        return
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        if (task.hasChildren && !collapsedTaskIds.has(selection)) {
          interaction.handleToggleCollapse(selection)
        } else {
          goTo(task.parent ?? roots[roots.indexOf(selection) - 1])
        }
        return
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault()
        if (task.hasChildren && collapsedTaskIds.has(selection)) {
          interaction.handleToggleCollapse(selection)
        } else {
          const firstChild = displayLayout.visibleChildrenByTask.get(selection)?.[0]
          if (firstChild) goTo(firstChild)
          else if (roots.includes(selection)) goTo(roots[roots.indexOf(selection) + 1])
        }
        return
      }

      if (e.key === 'Home') {
        e.preventDefault()
        goTo(order[0])
        return
      }
      if (e.key === 'End') {
        e.preventDefault()
        goTo(order.at(-1))
      }
    }

    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [graph, displayLayout, selection, interaction, collapsedTaskIds, onActivateTask])
}
