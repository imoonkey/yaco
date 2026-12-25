import { useState, useCallback, useEffect } from 'react'
import { flushSync } from 'react-dom'
import { writeTextToClipboard } from '../lib/clipboard'
import { projectKeys } from '../lib/keys'
import { Menu, MenuItem, MenuDivider } from './Menu'
import { useContextMenu } from './useContextMenu'
import { BadgeCount } from './BadgeCount'
import { closedPills, STRIP_GAP, STRIP_TOGGLE_WIDTH, useStripSizes } from './projectStrip'
import { sumBadges } from '../lib/attentionColors'
import type { Project } from '../types'
import type { AttentionBadge } from '../hooks/useAttention'

export function ProjectList({
  projects,
  activeProject,
  badgesByProject,
  projectSessionCounts,
  onSelect,
  onReorder,
  onRemove,
  onMarkAllRead,
  isMobile = false,
}: {
  projects: Project[]
  activeProject: string
  badgesByProject: Record<string, AttentionBadge>
  /** `null` until the first answer. */
  projectSessionCounts: Record<string, { active: number; total: number }> | null
  onSelect: (name: string) => void
  onReorder: (fromName: string, toName: string) => void
  onRemove: (project: Project) => void
  onMarkAllRead: (projectName: string) => void
  isMobile?: boolean
}) {
  const [draggedProject, setDraggedProject] = useState<string | null>(null)
  const menu = useContextMenu()
  const [menuProject, setMenuProject] = useState<Project | null>(null)
  const [metaHeld, setMetaHeld] = useState(false)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { setMetaHeld(e.metaKey && !e.ctrlKey) }
    const onKeyUp = (e: KeyboardEvent) => { setMetaHeld(e.metaKey && !e.ctrlKey) }
    const clear = () => setMetaHeld(false)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', clear)
    document.addEventListener('visibilitychange', clear)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', clear)
      document.removeEventListener('visibilitychange', clear)
    }
  }, [])

  const handleDragStart = useCallback((e: React.DragEvent, name: string) => {
    e.dataTransfer.setData('text/plain', name)
    e.dataTransfer.effectAllowed = 'move'
    setDraggedProject(name)
  }, [])

  const handleDrop = useCallback((e: React.DragEvent, targetName: string) => {
    e.preventDefault()
    if (!draggedProject || draggedProject === targetName) return
    onReorder(draggedProject, targetName)
    setDraggedProject(null)
  }, [draggedProject, onReorder])

  const [expanded, setExpanded] = useState(false)
  const { stripRef, sizes } = useStripSizes(isMobile, projects)
  const closed = isMobile && sizes
    ? closedPills(sizes.pills, projects.findIndex(({ name }) => name === activeProject), sizes.room)
    : null
  const folds = closed !== null && closed.size < projects.length
  const hidden = folds && !expanded ? projects.filter((_, idx) => !closed.has(idx)) : []
  const hiddenBadge = sumBadges(hidden.map(({ name }) => badgesByProject[name]))

  const fold = () => {
    if (!expanded) return
    flushSync(() => setExpanded(false))
    stripRef.current?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <div
      ref={stripRef}
      className={isMobile ? 'project-strip' : 'flex flex-col gap-0.5 px-1 py-1'}
      // The counts give the pills their width: shown before them, the pills would jump.
      style={isMobile ? { gap: STRIP_GAP, visibility: projectSessionCounts ? undefined : 'hidden' } : undefined}
    >
      {isMobile && <span data-room className="project-strip-room" />}
      {projects.map((project, idx) => {
        const isActive = activeProject === project.name
        const badge = badgesByProject[project.name]
        const sc = projectSessionCounts?.[project.name]
        const shortcutIndex = idx < 9 ? idx + 1 : null
        return (
          <div key={project.name} data-pill={isMobile || undefined} data-hidden={hidden.includes(project) || undefined}>
            <button
              draggable
              data-active={isActive || undefined}
              data-selected={isActive || undefined}
              onDragStart={e => handleDragStart(e, project.name)}
              onDragEnd={() => setDraggedProject(null)}
              onDragOver={e => e.preventDefault()}
              onDrop={e => handleDrop(e, project.name)}
              onClick={() => { fold(); onSelect(project.name) }}
              {...menu.bind(() => setMenuProject(project))}
              className={`list-row w-full text-left px-2 py-0.5 text-ui-md font-medium flex items-center gap-1 ${
                isActive ? 'text-[var(--sol-blue)]' : 'text-[var(--sol-text)] hover:text-[var(--sol-text-dark)]'
              }`}
              style={{ opacity: draggedProject === project.name ? 0.55 : 1 }}
            >
              <span className="truncate flex-shrink min-w-0">{project.name}</span>
              {metaHeld && !isMobile && shortcutIndex !== null && (
                <span
                  className="text-ui-xs tabular-nums px-1 rounded shrink-0"
                  style={{
                    color: 'var(--sol-text-faint)',
                    border: '1px solid var(--sol-border)',
                    background: 'var(--sol-subtle-bg)',
                  }}
                  title={projectKeys(shortcutIndex)}
                >
                  {shortcutIndex}
                </span>
              )}
              <span className="flex items-center gap-1 shrink-0 ml-auto">
                {badge && <BadgeCount count={badge.count} color={badge.color} className={isMobile ? 'project-strip-badge' : ''} />}
                {sc && sc.total > 0 && (
                  <span
                    className="text-ui-md tabular-nums"
                    style={{ color: 'var(--sol-text-faint)' }}
                    title={`${sc.active} active / ${sc.total} total sessions`}
                  >
                    {sc.active}/{sc.total}
                  </span>
                )}
              </span>
            </button>
          </div>
        )
      })}
      {folds && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={expanded ? undefined : `+${hidden.length} more projects${hiddenBadge.count > 0 ? `, ${hiddenBadge.count} unread` : ''}`}
          onClick={() => (expanded ? fold() : setExpanded(true))}
          className="list-row shrink-0 flex items-center justify-center font-medium text-[var(--sol-text)]"
          style={{ width: STRIP_TOGGLE_WIDTH }}
        >
          {expanded ? 'Less' : `+${hidden.length}`}
          <BadgeCount count={hiddenBadge.count} color={hiddenBadge.color} className="project-strip-badge" />
        </button>
      )}
      {projects.length === 0 && (
        <div className="px-2 py-3 text-ui-sm text-center" style={{ color: 'var(--sol-text)' }}>
          No projects
        </div>
      )}

      {menu.position && menuProject && (
        <Menu position={menu.position} exiting={menu.exiting} armed={menu.armed} focusOnOpen={menu.focusOnOpen} onExitDone={menu.onExitDone}>
          <MenuItem label="Copy Path" onClick={() => { writeTextToClipboard(menuProject.path); menu.close() }} />
          <MenuItem label="Mark All Read" onClick={() => { onMarkAllRead(menuProject.name); menu.close() }} />
          <MenuDivider />
          <MenuItem label="Remove" danger onClick={() => { onRemove(menuProject); menu.close() }} />
        </Menu>
      )}
    </div>
  )
}
