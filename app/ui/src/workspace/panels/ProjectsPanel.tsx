// ProjectsPanel — the project list plus its add-project action.
//
// Design (Panel Encapsulation › ProjectsPanel): "Owns the add-project action and
// renders ProjectList. It consumes project list inputs from env and
// project-management commands from the provider." It is a FRAMED panel: it
// borrows the shared section header (title "Projects" + the add-project action)
// the same way the inline `Projects` section did via `SectionHeader`. The header
// is published through the `useHeader` hook contract from the scaffold; the body
// renders `ProjectList`.
import { CalendarClock, Plus } from 'lucide-react'
import { ProjectList } from '../../components/ProjectList'
import { useWorkspaceEnv } from '../context'
import { PANEL_META } from '../panelMeta'
import type { PanelDefinition, PanelHeaderSlots } from '../panelRegistry'

// Body: render `ProjectList` from env inputs + project-management callbacks.
// ProjectList shows projects only; the worktree selector lives in the Files
// header (design: §P2).
//
// This module co-locates its body/header components with the `PanelDefinition`
// object it exports. That object is a non-component export, so fast refresh
// cannot hot-swap this file — the component-only rule is disabled here.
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

// Header: publishes the schedules and add-project actions into the shared framed header. No
// dynamic title, badge, or stats — the static "Projects" title carries through.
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

// Registration object the integrator (phase 3h) assembles into the registry.
export const projectsPanelDef: PanelDefinition = {
  ...PANEL_META.projects,
  Component: ProjectsPanelBody,
  useHeader: useProjectsHeader,
}
