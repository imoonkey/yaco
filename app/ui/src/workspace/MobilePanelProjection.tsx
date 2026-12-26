import { nextTrail } from './paneTrail'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Sun, Moon, X, AlertTriangle, FileDiff, Save } from 'lucide-react'
import { PaneSwitch } from '../components/PaneSwitch'
import { LandscapeNav } from '../components/LandscapeNav'
import { SkinPicker } from '../components/SkinPicker'
import { toggleTheme } from '../lib/theme'
import { PanelHost } from './PanelHost'
import { PanelChromeContext, type PanelChromeSlot } from './panelChrome'
import { collectFramedLeaves } from './desktopTreeSizing'
import { editorTabsInGroup, terminalTabsInGroup, tabIdToPath, groupOf, editorTabView } from './panelLayoutModel'
import { tabName, computeDisambigSuffixes } from './tabLabels'
import { FileTypeIcon } from '../components/fileExplorerIcons'
import { mobileDockPanels, type MobileDock } from './panelMeta'
import {
  useWorkspaceEnv, useWorkspaceLayout, useWorkspaceCommands, useWorkspaceSelection,
  useWorkspaceEditorTabs, useWorkspaceVoiceSurface,
} from './context'
import { mobileDockToPane, isDiffTab, isFileTab, type MobilePane, type EditorGroupTab } from '../hooks/workspaceTypes'
import { Menu, MenuItem } from '../components/Menu'
import { useContextMenu } from '../components/useContextMenu'
import { useBackLayer } from '../hooks/useBackLayer'
import { VoiceControl } from '../components/VoiceControl'
import { EditorActions } from './EditorActions'

export type MobilePanelProjectionProps = {
  rootRef: RefObject<HTMLDivElement | null>
  searchOverlay: ReactNode | null
  onInteractionCapture: () => void
}

// Labels only: a phone header has no room for four labels with icons. The same names as in
// `LandscapeNav`.
const PANE_OPTIONS: { id: MobilePane; label: string }[] = [
  { id: 'files', label: 'Browse' },
  { id: 'editor', label: 'Editor' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'terminal', label: 'Terminal' },
]

// An expanded section shares the free height but keeps its header and about five rows (more for the
// sessions); the pane scrolls when they do not all fit.
const SHARED_SECTION = 'flex-[1_0_160px] min-h-0 flex flex-col'
const BROWSE_CHROME: Record<string, { expanded: string; body: string }> = {
  projects: { expanded: 'shrink-0 flex flex-col', body: 'shrink-0' },
  // A search, the worktree list or a comparison is what the user came for, so it gets most of the
  // screen.
  files: { expanded: `${SHARED_SECTION} has-[[data-search]]:basis-[70dvh]`, body: 'flex-1 min-h-0 flex flex-col' },
  changes: { expanded: `${SHARED_SECTION} has-[[data-compare]]:basis-[70dvh]`, body: 'flex-1 min-h-0 overflow-y-auto py-1' },
  sessions: { expanded: 'flex-[3_0_400px] min-h-0 flex flex-col', body: 'flex-1 min-h-0 overflow-hidden' },
}

const COLLAPSED_CONTAINER = 'shrink-0 flex flex-col'

// At least 36px, so that the chrome clears the corners of the device.
const LANDSCAPE_PAD = {
  paddingLeft: 'max(env(safe-area-inset-left, 0px), env(safe-area-inset-right, 0px), 36px)',
  paddingRight: 'max(env(safe-area-inset-left, 0px), env(safe-area-inset-right, 0px), 36px)',
  paddingTop: 8,
  paddingBottom: 8,
} as const

const MARGIN_RIGHT = 'calc(max(env(safe-area-inset-left, 0px), env(safe-area-inset-right, 0px), 36px) - 34px)'
const MARGIN_TOP = 'max(env(safe-area-inset-top, 0px), 24px)'

// Over the title of the pane, left of its buttons. The editor and the tasks have no title, and their
// bars are all buttons.
const BESIDE_BUTTONS = 'top-px left-1 right-[80px] h-[26px]'
const AT_END = 'bottom-2 inset-x-2 h-9'
const NOTICE_PLACE: Record<MobileDock, string> = { browse: BESIDE_BUTTONS, terminal: BESIDE_BUTTONS, editor: AT_END, tasks: AT_END }

export function MobilePanelProjection({ rootRef, searchOverlay, onInteractionCapture }: MobilePanelProjectionProps) {
  const { viewport, notificationBell, notice, usageIndicator } = useWorkspaceEnv()
  const { isLandscape, isTouch } = viewport
  const { panelLayout, layout, mobileBack } = useWorkspaceLayout()
  const commands = useWorkspaceCommands()
  const voice = useWorkspaceVoiceSurface()
  const setMobilePane = commands.actions.setMobilePane
  const browseTopRef = useRef(0)
  const [isBrowseScrolled, setBrowseScrolled] = useState(false)
  const collapsePanel = commands.collapsePanel

  const activeDock = panelLayout.mobile.activeDock
  const activePane = mobileDockToPane(activeDock)
  const [trail, setTrail] = useState<MobilePane[]>(['files'])
  const nowTrail = nextTrail(trail, activePane, mobileBack)
  if (nowTrail !== trail) setTrail(nowTrail)
  // From the whole desktop tree: the active instance can be in a group of a sidebar.
  const { activeEditorId, activeTerminalId } = useWorkspaceSelection()
  const tree = panelLayout.desktop
  const editorGroupId = activeEditorId ? groupOf(tree, activeEditorId) : null
  const groupEditorTabs = editorGroupId ? editorTabsInGroup(tree, editorGroupId) : []
  const editorInstanceId =
    groupEditorTabs.find((t) => t.instanceId === activeEditorId)?.instanceId
    ?? groupEditorTabs[0]?.instanceId
    ?? ''
  const activeEditorTabId = groupEditorTabs.find((t) => t.instanceId === editorInstanceId)?.tabId ?? ''
  const activeEditorView = editorTabView(groupEditorTabs.find((t) => t.instanceId === editorInstanceId) ?? null)
  const showMobileEditorActions = voice.editor.eligible
    || (!!activeEditorTabId && !isDiffTab(activeEditorTabId))
  const terminalGroupId = activeTerminalId ? groupOf(tree, activeTerminalId) : null
  const groupTerminals = terminalGroupId ? terminalTabsInGroup(tree, terminalGroupId) : []
  const terminalInstanceId =
    groupTerminals.find((t) => t.instanceId === activeTerminalId)?.instanceId
    ?? groupTerminals[0]?.instanceId
    ?? null

  const editorTabStrip = (
    <MobileEditorTabs
      tabs={groupEditorTabs}
      activeInstanceId={editorInstanceId}
      onSelect={(tabId, instanceId) => commands.selectTab(tabId, instanceId)}
      onClose={(instanceId) => commands.closePane(instanceId)}
      onSave={(tabId) => {
        const path = tabIdToPath(tabId)
        const file = commands.actions.filesRef.current[path]
        if (file) void commands.saveFile(path, file.draft ?? file.serverContent ?? '')
      }}
      onCloseWithoutSaving={(tab) => {
        commands.acceptDisk(tabIdToPath(tab.tabId))
        commands.closePane(tab.instanceId)
      }}
      actions={showMobileEditorActions ? (
        <>
          {voice.editor.eligible && (
            <VoiceControl
              capability={voice.editor.capability}
              state={voice.editor.state}
              onRecord={voice.editor.onRecord}
              onStop={voice.editor.onStop}
            />
          )}
          {activeEditorTabId && (
            <EditorActions
              tabId={activeEditorTabId}
              previewMode={activeEditorView.previewMode}
              splitDirection={activeEditorView.splitDirection}
              autocompleteEnabled={layout.autocompleteEnabled}
              isTouch={isTouch}
              onSetView={(patch) => commands.setTabView(editorInstanceId, patch)}
              onSetAutocomplete={commands.setAutocomplete}
            />
          )}
        </>
      ) : null}
    />
  )

  const chromeSlots = useMemo(() => {
    const slots: Record<string, PanelChromeSlot> = {}
    for (const leaf of collectFramedLeaves(panelLayout.desktop)) {
      const chrome = BROWSE_CHROME[leaf.panel]
      if (!chrome) continue
      slots[leaf.panel] = {
        collapsed: leaf.collapsed,
        onToggle: () => collapsePanel(leaf.panel, !leaf.collapsed),
        containerClassName: leaf.collapsed ? COLLAPSED_CONTAINER : chrome.expanded,
        bodyClassName: chrome.body,
      }
    }
    return slots
  }, [panelLayout.desktop, collapsePanel])

  return (
    <PanelChromeContext.Provider value={chromeSlots}>
      <div
        ref={rootRef}
        className={`flex h-full ${isTouch ? '' : 'select-none'}`}
        onMouseDownCapture={onInteractionCapture}
        onTouchStartCapture={onInteractionCapture}
        onKeyDownCapture={onInteractionCapture}
      >
        {trail.slice(1).map((pane, i) => <BackStep key={`${i}:${pane}`} onBack={() => setMobilePane(trail[i]!)} />)}
        {searchOverlay}
        <div
          className="flex-1 min-w-0 flex flex-col relative"
          style={isLandscape ? LANDSCAPE_PAD : undefined}
        >
          {isLandscape ? (
            <>
              <LandscapeNav activePane={activePane} onPaneChange={(pane) => setMobilePane(pane)} />
              <div className="absolute z-50 flex flex-col items-center gap-1.5" style={{ top: MARGIN_TOP, right: MARGIN_RIGHT, width: 32 }}>
                {notificationBell}
                {usageIndicator}
                <SkinPicker size={14} className="w-8 h-8" />
                <button
                  className="flex items-center justify-center rounded-lg cursor-pointer theme-toggle-single"
                  style={{ width: 32, height: 32, color: 'var(--sol-text-dim)', transition: 'color 120ms' }}
                  onClick={toggleTheme}
                  title="Toggle theme"
                  aria-label="Toggle theme"
                >
                  <Sun size={14} strokeWidth={2.5} className="icon-sun" />
                  <Moon size={14} strokeWidth={2.5} className="icon-moon" />
                </button>
              </div>
            </>
          ) : (
            <div className="shrink-0 border-b border-[var(--sol-border)] px-2 py-2 flex items-center gap-1" style={{ backgroundColor: 'var(--sol-editor-bg)' }}>
              <div className="flex-1 min-w-0">
                <PaneSwitch
                  options={PANE_OPTIONS}
                  value={activePane}
                  onChange={(v) => setMobilePane(v as MobilePane)}
                />
              </div>
              {usageIndicator}
              {notificationBell}
              <SkinPicker size={14} className="touch-reach p-1" />
              <button className="touch-reach theme-toggle-single shrink-0 rounded p-1 cursor-pointer text-[var(--sol-text-dim)] hover:text-[var(--sol-text)]" onClick={toggleTheme} title="Toggle theme" aria-label="Toggle theme" style={{ transition: 'color 120ms' }}>
                <Sun size={14} strokeWidth={2.5} className="icon-sun" />
                <Moon size={14} strokeWidth={2.5} className="icon-moon" />
              </button>
            </div>
          )}
          <div className="relative flex-1 min-h-0 flex flex-col">
            {notice && <div className={`absolute z-30 pointer-events-none ${isBrowseScrolled && activeDock === 'browse' ? AT_END : NOTICE_PLACE[activeDock]}`}>{notice}</div>}
            <ActiveDockPanes
              dock={activeDock}
              browseTopRef={browseTopRef}
              onBrowseScrolled={setBrowseScrolled}
              onBrowseFocus={() => commands.setFocusTarget('explorer')}
              editorInstanceId={editorInstanceId}
              terminalInstanceId={terminalInstanceId}
              editorTabStrip={editorTabStrip}
            />
          </div>
        </div>
      </div>
    </PanelChromeContext.Provider>
  )
}

function BackStep({ onBack }: { onBack: () => void }) {
  useBackLayer(true, onBack)
  return null
}

function ActiveDockPanes({ dock, browseTopRef, onBrowseScrolled, onBrowseFocus, editorInstanceId, terminalInstanceId, editorTabStrip }: {
  dock: MobileDock; browseTopRef: RefObject<number>; onBrowseScrolled: (scrolled: boolean) => void; onBrowseFocus: () => void; editorInstanceId: string; terminalInstanceId: string | null
  editorTabStrip: ReactNode
}) {
  const instanceOf = (panel: string): string | undefined =>
    panel === 'editor' ? editorInstanceId : panel === 'terminal' ? (terminalInstanceId ?? 'terminal') : undefined
  const panels = mobileDockPanels(dock).map((panel) => (
    <PanelHost key={panel} id={panel} instanceId={instanceOf(panel)} />
  ))
  if (dock === 'browse') {
    return <BrowsePane topRef={browseTopRef} onScrolled={onBrowseScrolled} onFocus={onBrowseFocus}>{panels}</BrowsePane>
  }
  if (dock === 'terminal') {
    return (
      <div className="flex-1 flex flex-col overflow-hidden min-w-0" style={{ backgroundColor: 'var(--sol-bg)' }}>
        {panels}
      </div>
    )
  }
  if (dock === 'editor') {
    return <>{editorTabStrip}{panels}</>
  }
  return <>{panels}</>
}

/** `topRef` keeps its scroll position while another pane is shown. */
function BrowsePane({ topRef, onScrolled, onFocus, children }: { topRef: RefObject<number>; onScrolled: (scrolled: boolean) => void; onFocus: () => void; children: ReactNode }) {
  const paneRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { paneRef.current!.scrollTop = topRef.current }, [topRef])
  return (
    <div
      ref={paneRef}
      data-testid="mobile-browse"
      className="h-full flex flex-col overflow-y-auto"
      style={{ backgroundColor: 'var(--sol-bg)' }}
      onMouseDown={onFocus}
      onScroll={e => {
        if (e.target !== e.currentTarget) return
        topRef.current = e.currentTarget.scrollTop
        onScrolled(e.currentTarget.scrollTop > 0)
      }}
    >
      {children}
    </div>
  )
}

// On touch a dirty tab has only its dot: no close without a question.
function MobileEditorTabs({ tabs, activeInstanceId, onSelect, onClose, onSave, onCloseWithoutSaving, actions }: {
  tabs: EditorGroupTab[]
  activeInstanceId: string
  onSelect: (tabId: string, instanceId: string) => void
  onClose: (instanceId: string) => void
  onSave: (tabId: string) => void
  onCloseWithoutSaving: (tab: EditorGroupTab) => void
  actions?: ReactNode
}) {
  // Subscribed here, so that a keystroke does not render the strip.
  const { dirtyTabs, conflictTabs } = useWorkspaceEditorTabs()
  const disambig = useMemo(() => computeDisambigSuffixes(tabs.map((t) => t.tabId)), [tabs])
  const menu = useContextMenu()
  const [contextTab, setContextTab] = useState<EditorGroupTab | null>(null)
  const closeContextTab = useCallback((tab: EditorGroupTab) => {
    onClose(tab.instanceId)
    menu.close()
  }, [menu, onClose])
  if (tabs.length === 0) return null
  const activeTabId = tabs.find((t) => t.instanceId === activeInstanceId)?.tabId ?? ''
  const activePath = tabIdToPath(activeTabId)
  const canSave = isFileTab(activeTabId) && dirtyTabs.has(activePath) && !conflictTabs.has(activePath)
  return (
    <div
      className="flex items-center shrink-0 min-w-0"
      style={{ height: 34, backgroundColor: 'var(--sol-bg)', borderBottom: '1px solid var(--sol-border)' }}
      data-testid="mobile-editor-tabs"
    >
      <div data-testid="mobile-editor-tab-list" className="flex-1 min-w-0 h-full flex items-center overflow-x-auto overflow-y-hidden">
        {tabs.map((tab) => {
          const isActive = tab.instanceId === activeInstanceId
          const path = tabIdToPath(tab.tabId)
          const isDirty = dirtyTabs.has(path)
          const isConflict = conflictTabs.has(path)
          const isDiff = isDiffTab(tab.tabId)
          const suffix = disambig.get(tab.tabId)
          return (
            <div
              key={tab.instanceId}
              data-testid="mobile-editor-tab"
              data-tab-instance={tab.instanceId}
              data-tab-active={isActive || undefined}
              onClick={() => onSelect(tab.tabId, tab.instanceId)}
              {...menu.bind(() => setContextTab(tab))}
              title={tab.tabId}
              className="flex items-center gap-1 px-2 h-full cursor-pointer text-ui-sm shrink-0"
              style={{
                borderRight: '1px solid var(--sol-border)',
                backgroundColor: isActive ? 'var(--sol-editor-bg)' : 'var(--sol-bg)',
                color: isActive ? 'var(--sol-text-dark)' : 'var(--sol-text)',
                borderTop: isActive ? `2px solid ${isConflict || isDiff ? 'var(--sol-warning)' : 'var(--sol-text)'}` : '2px solid transparent',
                fontStyle: tab.preview ? 'italic' : undefined,
              }}
            >
              {isDiff
                ? <FileDiff size={13} aria-hidden="true" className="shrink-0" />
                : <FileTypeIcon name={tab.tabId} />}
              <span className="truncate max-w-[140px] pr-0.5">{tabName(tab.tabId)}</span>
              {suffix && <span className="text-ui-xs ml-0.5 shrink-0" style={{ color: 'var(--sol-text-faint)' }}>{suffix}</span>}
              {isConflict ? (
                <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0" style={{ color: 'var(--sol-warning)' }} title="File changed on disk"><AlertTriangle size={11} /></span>
              ) : isDirty ? (
                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: 'var(--sol-text-dark)' }} />
              ) : (
                <button
                  onClick={(e) => { e.stopPropagation(); onClose(tab.instanceId) }}
                  className="touch-reach pointer-coarse:after:-inset-x-2! w-4 h-4 flex items-center justify-center rounded cursor-pointer hover:bg-sol-hover-bg shrink-0"
                  style={{ color: 'var(--sol-text-dim)' }}
                  aria-label={`Close ${tabName(tab.tabId)}`}
                ><X size={12} /></button>
              )}
            </div>
          )
        })}
      </div>
      {(actions || canSave) && (
        <div
          data-testid="mobile-editor-actions"
          className="relative z-10 h-full flex items-center shrink-0 gap-1 px-1"
          style={{ borderLeft: '1px solid var(--sol-border)', backgroundColor: 'var(--sol-bg)' }}
        >
          {canSave && (
            <button type="button" aria-label="Save" title="Save" onClick={() => onSave(activeTabId)}
              className="touch-reach flex items-center justify-center rounded cursor-pointer" style={{ width: 34, height: 28, color: 'var(--sol-blue)' }}>
              <Save size={14} aria-hidden="true" />
            </button>
          )}
          {actions}
        </div>
      )}
      {menu.position && contextTab && (() => {
        const path = tabIdToPath(contextTab.tabId)
        const dirty = dirtyTabs.has(path)
        return (
          <Menu position={menu.position} exiting={menu.exiting} armed={menu.armed} focusOnOpen={menu.focusOnOpen} onExitDone={menu.onExitDone}>
            {dirty && isFileTab(contextTab.tabId) && (
              <MenuItem label="Save" onClick={() => { onSave(contextTab.tabId); menu.close() }} />
            )}
            {dirty ? (
              <MenuItem label="Close Without Saving" danger onClick={() => { onCloseWithoutSaving(contextTab); menu.close() }} />
            ) : (
              <MenuItem label="Close" onClick={() => closeContextTab(contextTab)} />
            )}
          </Menu>
        )
      })()}
    </div>
  )
}
