import { useContext, type ReactNode } from 'react'
import { GripVertical } from 'lucide-react'
import type { PanelHeaderHook } from './panelRegistry'
import type { PanelChrome } from './panelMeta'
import type { PanelChromeSlot } from './panelChrome'
import type { PanelId } from './context'
import { WorkspaceCommandsContext, WorkspaceEnvContext } from './context'
import { SectionHeader } from './SectionHeader'
import { usePanelInstance } from './panelInstance'
import { useDragControls } from './WorkspaceDragContext'
import { Menu, MenuItem } from '../components/Menu'
import { useContextMenu } from '../components/useContextMenu'

export type PanelFrameProps = {
  chrome: PanelChrome
  title: string
  useHeader?: PanelHeaderHook
  slot?: PanelChromeSlot
  panelId?: PanelId
  children: ReactNode
}

// A constant, so that `FramedHeader` always calls the same hook.
const EMPTY_HEADER: PanelHeaderHook = () => ({})

const NOOP = () => {}

export function PanelFrame({ chrome, title, useHeader, slot, panelId, children }: PanelFrameProps) {
  if (chrome === 'unframed') return <>{children}</>

  const collapsed = slot?.collapsed ?? false
  return (
    <div className={slot?.containerClassName ?? 'flex flex-col h-full min-h-0'}>
      <FramedHeader
        title={title}
        useHeader={useHeader ?? EMPTY_HEADER}
        collapsed={collapsed}
        onToggle={slot?.onToggle ?? NOOP}
        panelId={panelId}
      />
      {!collapsed && (
        <div className={slot?.bodyClassName ?? 'flex-1 min-h-0 overflow-auto'}>
          {children}
        </div>
      )}
    </div>
  )
}

function FramedHeader({ title, useHeader, collapsed, onToggle, panelId }: {
  title: string; useHeader: PanelHeaderHook; collapsed: boolean; onToggle: () => void; panelId?: PanelId
}) {
  const { title: dynamicTitle, actions, badge, stats } = useHeader()
  const instance = usePanelInstance()
  const drag = useDragControls()
  const isMobile = useContext(WorkspaceEnvContext)?.viewport?.isMobile ?? false
  const commands = useContext(WorkspaceCommandsContext)
  const resetMenu = useContextMenu()
  const grab = panelId && !isMobile ? (
    <>
      <button type="button" draggable={!collapsed}
        onDragStart={(e) => drag.start(e, { kind: 'dock', instanceId: instance?.instanceId ?? panelId, panel: panelId })}
        onDragEnd={drag.clear}
        aria-label={`Move ${dynamicTitle ?? title} panel`} title="Drag to move panel; right-click or long-press to reset layout"
        aria-haspopup={commands ? 'menu' : undefined}
        className="flex items-center justify-center w-4 h-4 cursor-grab active:cursor-grabbing"
        style={{ color: 'var(--sol-text-faint)' }}
        {...(commands ? resetMenu.bind() : {})}>
        <GripVertical size={13} aria-hidden="true" />
      </button>
      {commands && resetMenu.position && (
        <Menu position={resetMenu.position} exiting={resetMenu.exiting} armed={resetMenu.armed} focusOnOpen={resetMenu.focusOnOpen} onExitDone={resetMenu.onExitDone}>
          <MenuItem label="Reset layout" onClick={() => { commands.resetLayout(); resetMenu.close() }} />
        </Menu>
      )}
    </>
  ) : null
  const headerActions = panelId
    ? <div className="flex items-center gap-0.5">{actions}{grab}</div>
    : actions
  return (
    <SectionHeader
      title={dynamicTitle ?? title}
      collapsed={collapsed}
      onToggle={onToggle}
      actions={headerActions}
      badge={badge}
      stats={stats}
    />
  )
}
