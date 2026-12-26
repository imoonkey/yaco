import { Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { X, AlertTriangle, Columns2, Rows2, FileDiff, ListTodo } from 'lucide-react'
import { isDiffTab, isFileTab } from '../hooks/workspaceTypes'
import { WorkspaceDataContext, WorkspaceEnvContext, WorkspaceLayoutContext, WorkspaceCommandsContext, useWorkspaceEditorTabs, type GroupPlacement, type SplitSide } from './context'
import type { GroupTab, PreviewMode, SplitDirection, EditorTabView } from '../hooks/workspaceTypes'
import { KEYS, withKeys } from '../lib/keys'
import { tabIdToPath } from './panelLayoutModel'
import { taskAsName } from '../lib/sessionLook'
import { tabName, computeDisambigSuffixes, tabCloseLabel } from './tabLabels'
import { EditorActions } from './EditorActions'
import { FileTypeIcon } from '../components/fileExplorerIcons'
import { ProviderIcon } from '../components/SessionIcons'
import { Menu, MenuItem, MenuDivider } from '../components/Menu'
import { AgentViewToggle } from '../chat/AgentViewToggle'
import { hasChat } from '../chat/agentView'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { useContextMenu } from '../components/useContextMenu'
import { useDrag, useDragControls, isPaneDrag } from './WorkspaceDragContext'
import { tabInsertIndex, legalZones, type Rect, type Region } from './dndGeometry'
import { InsertionMarker } from './InsertionMarker'

export type GroupTabBarProps = {
  groupId: string
  region: Region
  tabs: GroupTab[]
  activeTab: string
  isActiveGroup: boolean
  terminalBindings: Record<string, string>
  /** Files open in 2 or more tabs: a dirty one closes without a question. */
  pathsOpenElsewhere: ReadonlySet<string>
  onSelectTab: (instanceId: string) => void
  onCloseTab: (instanceId: string) => void
  onSplit: (side: SplitSide) => void
  onMoveTab: (fromGroupId: string, instanceId: string, toGroupId: string, toIndex: number) => void
  onPinTab: (instanceId: string) => void
  onMoveGroup: (groupId: string, placement: GroupPlacement) => void
  onCloseGroup: () => void
  canCloseGroup?: boolean
  onActivateGroup: () => void
  onDiscardDirty: (path: string) => void
  onSaveTab?: (tabId: string) => void
  editorPrefs?: { previewMode: PreviewMode; splitDirection: SplitDirection; autocompleteEnabled: boolean }
  onSetView?: (patch: Partial<EditorTabView>) => void
  onSetAutocomplete?: (enabled: boolean) => void
}

const BAR_STYLE: React.CSSProperties = {
  height: 32, borderBottom: '1px solid var(--sol-border)',
}

const SPLIT_BTN_STYLE: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  width: 22, height: 22, padding: 0, border: 'none', borderRadius: 'calc(3px * var(--round))',
  cursor: 'pointer', background: 'transparent', color: 'var(--sol-text-dim)',
}

const SPLIT_ITEMS: { label: string; side: SplitSide }[] = [
  { label: 'Split Up', side: 'above' },
  { label: 'Split Down', side: 'below' },
  { label: 'Split Left', side: 'left' },
  { label: 'Split Right', side: 'right' },
]

export function GroupTabBar(props: GroupTabBarProps) {
  const {
    groupId, region, tabs, activeTab, isActiveGroup, terminalBindings,
    pathsOpenElsewhere, onSelectTab, onCloseTab, onSplit, onMoveTab, onPinTab, onMoveGroup,
    onCloseGroup, canCloseGroup, onActivateGroup, onDiscardDirty, onSaveTab, editorPrefs, onSetView, onSetAutocomplete,
  } = props

  // Subscribed here and not in PanelGroup, so that only this strip renders again.
  const { dirtyTabs, conflictTabs } = useWorkspaceEditorTabs()

  const menu = useContextMenu()
  // Without a subscription: a render of this bar inside `dragstart` aborts the drag
  // (`WorkspaceDragContext`).
  const dragControls = useDragControls()
  const dragPayload = useDrag().payload
  const stripRef = useRef<HTMLDivElement>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)
  const [mergeHint, setMergeHint] = useState(false)
  const canSplit = region === 'center'
  const showMenu = canSplit || tabs.length === 0
  // Optional: the strip also renders in tests without the providers.
  const resource = useContext(WorkspaceDataContext)?.sessions
  const sessions = resource?.projectSessions
  // The last row of a session that is gone too: after a crash its tab waits for it.
  const [known, setKnown] = useState({ sessions, rows: new Map(sessions?.map((s) => [s.name, s])) })
  if (known.sessions !== sessions) setKnown({ sessions, rows: new Map([...known.rows, ...(sessions ?? []).map((s) => [s.name, s] as const)]) })
  const isTouch = useContext(WorkspaceEnvContext)?.viewport.isTouch ?? false
  const separateKinds = useContext(WorkspaceLayoutContext)?.panelLayout?.panelState?.separateKinds ?? false
  const toggleSeparateKinds = useContext(WorkspaceCommandsContext)?.toggleSeparateKinds

  const [pendingClose, setPendingClose] = useState<{ instanceId: string; tabId: string } | null>(null)
  const [contextTab, setContextTab] = useState<GroupTab | null>(null)

  const disambig = useMemo(
    () => computeDisambigSuffixes(tabs.flatMap((t) => (t.kind === 'editor' ? [t.tabId] : []))),
    [tabs],
  )

  const activeTabNode = tabs.find((t) => t.instanceId === activeTab)
  const activeEditorTabId = activeTabNode && activeTabNode.kind === 'editor' ? activeTabNode.tabId : null

  const activeSession = activeTabNode?.kind === 'terminal' ? terminalBindings[activeTabNode.instanceId] : undefined
  const showsAgent = hasChat(known.rows.get(activeSession ?? '')?.provider)

  // Asks only for the last view of a dirty file. By path: a diff tab has the state of its file.
  const requestClose = useCallback((tab: GroupTab, e?: React.MouseEvent) => {
    e?.stopPropagation()
    if (tab.kind === 'editor') {
      const path = tabIdToPath(tab.tabId)
      if (dirtyTabs.has(path) && !pathsOpenElsewhere.has(path)) {
        setPendingClose({ instanceId: tab.instanceId, tabId: tab.tabId })
        return
      }
    }
    onCloseTab(tab.instanceId)
  }, [dirtyTabs, pathsOpenElsewhere, onCloseTab])

  const closeWithoutSaving = useCallback((tab: GroupTab) => {
    if (tab.kind === 'editor') onDiscardDirty(tabIdToPath(tab.tabId))
    onCloseTab(tab.instanceId)
  }, [onCloseTab, onDiscardDirty])

  const order = tabs.map((t) => t.instanceId).join()
  useEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const show = () => strip.querySelector('[data-tab-active]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    show()
    const observer = new ResizeObserver(show)
    observer.observe(strip)
    return () => observer.disconnect()
  }, [activeTab, order])

  // A foreign drag has no pane mime, so check it and the payload.
  const measureTabs = useCallback((): Rect[] => {
    const root = stripRef.current
    if (!root) return []
    return Array.from(root.querySelectorAll<HTMLElement>('[data-testid="group-tab"]')).map((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.left, y: r.top, width: r.width, height: r.height }
    })
  }, [])

  const clearDropFeedback = () => { setDropIndex(null); setMergeHint(false) }

  const onStripDragOver = useCallback((e: React.DragEvent) => {
    const payload = dragControls.peek()
    if (!payload || !isPaneDrag(e)) return
    const zones = legalZones({ kind: payload.kind }, { region, kind: 'group' })
    if (payload.kind === 'tab' && zones.has('tab')) {
      e.preventDefault()
      setDropIndex(tabInsertIndex(measureTabs(), e.clientX))
      setMergeHint(false)
    } else if (payload.kind === 'group' && zones.has('center')) {
      e.preventDefault()
      setMergeHint(payload.groupId !== groupId)
      setDropIndex(null)
    } else {
      clearDropFeedback()
    }
  }, [dragControls, region, groupId, measureTabs])

  const onStripDragLeave = useCallback((e: React.DragEvent) => {
    if (!stripRef.current?.contains(e.relatedTarget as Node | null)) clearDropFeedback()
  }, [])

  const onStripDrop = useCallback((e: React.DragEvent) => {
    const payload = dragControls.peek()
    clearDropFeedback()
    if (!payload || !isPaneDrag(e)) return
    const zones = legalZones({ kind: payload.kind }, { region, kind: 'group' })
    if (payload.kind === 'tab' && zones.has('tab')) {
      e.preventDefault()
      const rawIndex = tabInsertIndex(measureTabs(), e.clientX)
      // The tab is removed before the insert, so a move to the right in the same group must aim one
      // slot earlier.
      const fromIndex = tabs.findIndex((t) => t.instanceId === payload.instanceId)
      const sameGroupRightward = payload.fromGroupId === groupId && fromIndex !== -1 && fromIndex < rawIndex
      onMoveTab(payload.fromGroupId, payload.instanceId, groupId, sameGroupRightward ? rawIndex - 1 : rawIndex)
    } else if (payload.kind === 'group' && zones.has('center')) {
      e.preventDefault()
      if (payload.groupId !== groupId) onMoveGroup(payload.groupId, { kind: 'merge', targetGroupId: groupId })
    }
    dragControls.clear()
  }, [dragControls, region, groupId, tabs, measureTabs, onMoveTab, onMoveGroup])

  const chooseSplit = (side: SplitSide) => { onSplit(side); menu.close() }

  const dragging = !!dragPayload
  const showMarkerAt = (i: number) => dragging && dropIndex === i
  const splitMenuHandlers = menu.bind(() => setContextTab(null))

  return (
    <div className="flex items-center shrink-0" style={BAR_STYLE} data-group-tab-bar={groupId}>
      <div
        ref={stripRef}
        className="flex-1 min-w-0 flex items-center h-full overflow-x-auto overflow-y-hidden"
        style={{ backgroundColor: dragging && mergeHint ? 'color-mix(in srgb, var(--sol-accent) 12%, transparent)' : undefined }}
        onDragOver={onStripDragOver}
        onDragLeave={onStripDragLeave}
        onDrop={onStripDrop}
      >
        {tabs.map((tab, index) => {
          const isActive = tab.instanceId === activeTab
          const isEditor = tab.kind === 'editor'
          const isTasks = tab.kind === 'tasks'
          const isDirty = isEditor && dirtyTabs.has(tabIdToPath(tab.tabId))
          const isConflict = isEditor && conflictTabs.has(tabIdToPath(tab.tabId))
          const isDiff = isEditor && isDiffTab(tab.tabId)
          const isPreview = tab.kind !== 'tasks' && !!tab.preview
          const suffix = isEditor ? disambig.get(tab.tabId) : undefined
          const session = tab.kind === 'terminal' ? terminalBindings[tab.instanceId] : undefined
          const row = session ? known.rows.get(session) : undefined
          const provider = row?.provider
          const label = isEditor ? tabName(tab.tabId) : isTasks ? 'Tasks' : (session && resource?.renaming.get(session) || row && taskAsName(row) || session || 'Terminal')
          const closeLabel = isEditor ? tabCloseLabel(tab.tabId) : isTasks ? 'Close tasks' : 'Close terminal'
          const labelColor = isActiveGroup
            ? (isActive ? 'var(--sol-text-dark)' : 'var(--sol-text)')
            : 'var(--sol-text-faint)'
          return (
            <Fragment key={tab.instanceId}>
              {showMarkerAt(index) && <InsertionMarker />}
              <div
                data-testid="group-tab"
                data-tab-instance={tab.instanceId}
                data-tab-kind={tab.kind}
                data-tab-active={isActive || undefined}
                draggable={!isTouch}
                onDragStart={(e) => dragControls.start(e, { kind: 'tab', fromGroupId: groupId, instanceId: tab.instanceId })}
                onDragEnd={dragControls.clear}
                onClick={() => onSelectTab(tab.instanceId)}
                onDoubleClick={() => { if (isPreview) onPinTab(tab.instanceId) }}
                {...(showMenu ? menu.bind(() => setContextTab(tab)) : {})}
                title={isEditor ? tab.tabId : session && label !== session ? `${label}\n${session}` : label}
                className={`pane-tab group flex items-center gap-1 px-1.5 cursor-pointer text-ui-md shrink-0 ${isActiveGroup ? 'font-medium' : ''}`}
                style={{
                  color: labelColor,
                  fontStyle: isPreview ? 'italic' : undefined,
                  opacity: dragPayload?.kind === 'tab' && dragPayload.instanceId === tab.instanceId ? 0.4 : undefined,
                }}
              >
                {isEditor
                  ? (isDiff
                      ? <FileDiff size={13} aria-hidden="true" className="shrink-0" />
                      : <FileTypeIcon name={tab.tabId} />)
                  : isTasks
                    ? <ListTodo size={13} aria-hidden="true" className="shrink-0" />
                    : <ProviderIcon provider={provider ?? 'terminal'} className="w-3.5 h-3.5 shrink-0" />}
                <span className={`truncate max-w-[120px] ${isPreview ? 'pr-0.5' : ''}`}>{label}</span>
                {suffix && <span className="text-ui-xs ml-0.5 shrink-0" style={{ color: 'var(--sol-text-faint)' }}>{suffix}</span>}
                {isConflict ? (
                  <span className="w-3 h-3 flex items-center justify-center shrink-0" style={{ color: 'var(--sol-warning)' }} title="File changed on disk"><AlertTriangle size={10} /></span>
                ) : isDirty ? (
                  <span className="relative w-3 h-3 flex items-center justify-center shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full shrink-0 group-hover:hidden" style={{ backgroundColor: 'var(--sol-text-dark)' }} />
                    <button onClick={(e) => requestClose(tab, e)}
                      className="hidden group-hover:flex w-3 h-3 items-center justify-center rounded cursor-pointer hover:bg-sol-hover-bg absolute inset-0" style={{ color: 'var(--sol-text-dim)', transition: 'background-color 120ms' }}
                      aria-label={closeLabel} title={isActiveGroup && isActive ? withKeys(closeLabel, KEYS.close) : closeLabel}
                    ><X size={10} /></button>
                  </span>
                ) : (
                  <button onClick={(e) => requestClose(tab, e)}
                    className={`w-3 h-3 flex items-center justify-center rounded cursor-pointer hover:bg-sol-hover-bg ${isTouch ? '' : 'opacity-0 group-hover:opacity-100'}`}
                    style={{ color: 'var(--sol-text-dim)', transition: 'opacity 120ms, background-color 120ms' }}
                    aria-label={closeLabel} title={isActiveGroup && isActive ? withKeys(closeLabel, KEYS.close) : closeLabel}
                  ><X size={10} /></button>
                )}
              </div>
            </Fragment>
          )
        })}
        {showMarkerAt(tabs.length) && <InsertionMarker />}
        {/* Tabs are siblings of this area, so the drag of a tab never starts here. */}
        <div className="flex-1 self-stretch flex items-center" style={{ minWidth: 32 }}
          draggable={!isTouch}
          onDragStart={(e) => dragControls.start(e, { kind: 'group', groupId })}
          onDragEnd={dragControls.clear}
          onClick={onActivateGroup} {...(showMenu ? menu.bind(() => setContextTab(null)) : {})} data-testid="group-empty-area">
          {tabs.length === 0 && <span className="px-3 text-ui-sm shrink-0" style={{ color: 'var(--sol-text)' }}>No files open</span>}
        </div>
      </div>

      <div className="flex items-center shrink-0 gap-0.5 px-1.5">
        {activeEditorTabId && editorPrefs && onSetView && onSetAutocomplete && (
          <EditorActions
            tabId={activeEditorTabId}
            previewMode={editorPrefs.previewMode}
            splitDirection={editorPrefs.splitDirection}
            autocompleteEnabled={editorPrefs.autocompleteEnabled}
            isTouch={isTouch}
            onSetView={onSetView}
            onSetAutocomplete={onSetAutocomplete}
          />
        )}
        {showsAgent && <AgentViewToggle />}
        {canSplit && (
          <button type="button" onClick={() => onSplit('right')} {...splitMenuHandlers}
            data-testid="split-group-right" title="Split group right" aria-label="Split group right" aria-haspopup="menu"
            style={SPLIT_BTN_STYLE}>
            <Columns2 size={13} aria-hidden="true" />
          </button>
        )}
        {canSplit && (
          <button type="button" onClick={() => onSplit('below')} {...splitMenuHandlers}
            data-testid="split-group-down" title="Split group down" aria-label="Split group down" aria-haspopup="menu"
            style={SPLIT_BTN_STYLE}>
            <Rows2 size={13} aria-hidden="true" />
          </button>
        )}
        {tabs.length === 0 && canCloseGroup && (
          <button type="button" onClick={onCloseGroup}
            data-testid="close-group" title={isActiveGroup ? withKeys('Close group', KEYS.close) : 'Close group'} aria-label="Close group"
            style={SPLIT_BTN_STYLE}>
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>

      {showMenu && menu.position && (
        <Menu position={menu.position} exiting={menu.exiting} armed={menu.armed} focusOnOpen={menu.focusOnOpen} onExitDone={menu.onExitDone}>
          {contextTab && contextTab.kind === 'editor' && isFileTab(contextTab.tabId) && dirtyTabs.has(tabIdToPath(contextTab.tabId)) && onSaveTab && (
            <MenuItem label="Save" onClick={() => { onSaveTab(contextTab.tabId); menu.close() }} />
          )}
          {contextTab && (
            contextTab.kind === 'editor' && dirtyTabs.has(tabIdToPath(contextTab.tabId))
              ? <MenuItem label="Close Without Saving" danger onClick={() => { closeWithoutSaving(contextTab); menu.close() }} />
              : <MenuItem label={contextTab.kind === 'terminal' ? 'Close Terminal' : 'Close'} onClick={() => { onCloseTab(contextTab.instanceId); menu.close() }} />
          )}
          {contextTab && canSplit && <MenuDivider />}
          {canSplit && SPLIT_ITEMS.map(({ label, side }) => (
            <MenuItem key={side} label={label} onClick={() => chooseSplit(side)} />
          ))}
          {canSplit && (
            <>
              <MenuDivider />
              {/* A checkbox toggle: it stays open so the check flip is visible. */}
              <MenuItem
                label="Separate editors and terminals"
                checked={separateKinds}
                onClick={() => toggleSeparateKinds?.()}
              />
            </>
          )}
          {tabs.length === 0 && (
            <>
              {canSplit && <MenuDivider />}
              <MenuItem label="Close Group" danger onClick={() => { onCloseGroup(); menu.close() }} />
            </>
          )}
        </Menu>
      )}

      {pendingClose && (
        <ConfirmDialog
          title="Discard unsaved changes?"
          description={`${tabName(pendingClose.tabId)} has unsaved changes that will be lost.`}
          confirmLabel="Close Without Saving"
          danger
          onConfirm={() => { onDiscardDirty(tabIdToPath(pendingClose.tabId)); onCloseTab(pendingClose.instanceId) }}
          onClose={() => setPendingClose(null)}
        />
      )}
    </div>
  )
}
