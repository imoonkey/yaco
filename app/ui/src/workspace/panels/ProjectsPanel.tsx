import { CalendarClock, Plus } from 'lucide-react'
import { ProjectList } from '../../components/ProjectList'
import { useWorkspaceEnv } from '../context'
import { PANEL_META } from '../panelMeta'
import type { PanelDefinition, PanelHeaderSlots } from '../panelRegistry'

// eslint-disable-next-line react-refresh/only-export-components
function ProjectsPanelBody() {
  const env = useWorkspaceEnv()
  return (
    <ProjectList
      projects={env.projects}
      activeProject={env.activeProject}
      badgesByProject={env.badgesByProject}
      projectSessionCounts={env.projectSessionCounts}
      onSelect={env.selectProject}
      onReorder={env.reorderProjects}
      onRemove={env.removeProject}
      onMarkAllRead={env.markAllRead}
      isMobile={env.viewport.isMobile}
    />
  )
}

function useProjectsHeader(): PanelHeaderSlots {
  const env = useWorkspaceEnv()
  return {
    actions: (
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={env.openSchedules}
          aria-label="Schedules"
          title="Schedules"
          className="section-header-icon-btn"
        >
          <CalendarClock />
        </button>
        <button
          type="button"
          onClick={env.addProject}
          aria-label="Add project"
          title="Add project"
          className="section-header-icon-btn"
        >
          <Plus />
        </button>
      </div>
    ),
  }
}

export const projectsPanelDef: PanelDefinition = {
  ...PANEL_META.projects,
  Component: ProjectsPanelBody,
  useHeader: useProjectsHeader,
}
