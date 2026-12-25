import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { PanelHost } from './PanelHost'
import { GroupTabBar } from './GroupTabBar'
import { DropOverlay } from './DropOverlay'
import { EmptyGroup } from './EmptyGroup'
import {
  useWorkspaceSelection, useWorkspaceCommands, useWorkspaceLayout,
  type PanelId, type SplitSide,
} from './context'
import type { PaneMarker } from './panelInstance'
import { collectIds, editorInstancesInOrder, editorTabView, groupBodies, groupCount, regionsOf, tabIdToPath, type GroupBody } from './panelLayoutModel'
import { editorTabByInstance } from '../hooks/useLayoutState'
import type { LayoutNode, TabsNode } from '../hooks/workspaceTypes'
import type { Region } from './dndGeometry'

export type PanelGroupProps = {
  group: TabsNode
  sizing: CSSProperties
  isMain: boolean
  markerFor: (type: PanelId, instanceId: string) => PaneMarker
}

// Each kept terminal costs a tmux client and a PTY on the server.
const MAX_MOUNTED_BODIES = 6
const PARK_MS = 5 * 60_000

/** One mounted body. `visibility` and not `display`, so that xterm keeps its cell size, and out of
 *  the viewport, where xterm draws nothing. `inert`,
 *  because Chromium still sends keys to a focused element that is only invisible. A hidden one has no
 *  pane markers: exactly one leaf per group may have them. */
function MountedBody({ body: { key, instanceId, kind, session, tab }, isActive, marker, onParkEnd }: {
  body: GroupBody
  isActive: boolean
  marker: PaneMarker | null
  onParkEnd: (key: string) => void
}) {
  const isParked = tab === null
  const end = useCallback(() => onParkEnd(key), [onParkEnd, key])
  useEffect(() => {
    if (!isParked) return
    const timer = setTimeout(end, PARK_MS)
    return () => clearTimeout(timer)
  }, [isParked, end])
  return (
    <div
      data-instance-id={isActive ? instanceId : undefined}
      data-panel-leaf={isActive ? kind : undefined}
      data-focused={(isActive && marker?.focused) || undefined}
      data-active={(isActive && marker?.active) || undefined}
      inert={!isActive}
      className={isActive
        ? 'flex flex-col flex-1 min-w-0 min-h-0'
        : 'absolute inset-0 flex flex-col invisible -translate-x-[100vw]'}
    >
      <PanelHost id={kind} instanceId={instanceId} visible={isActive} parked={isParked ? { session, end } : undefined} />
    </div>
  )
}

export function PanelGroup({ group, sizing, isMain, markerFor }: PanelGroupProps) {
  const selection = useWorkspaceSelection()
  const commands = useWorkspaceCommands()
  const { layout, panelLayout } = useWorkspaceLayout()
  const tree = panelLayout.desktop
  const isActiveGroup = selection.activeGroupId === group.id
  const canCloseGroup = groupCount(tree) > 1

  const region = useMemo<Region>(() => {
    const regions = regionsOf(tree)
    const inNode = (n: LayoutNode | null) => !!n && collectIds(n).has(group.id)
    return inNode(regions.left) ? 'left' : inNode(regions.right) ? 'right' : 'center'
  }, [tree, group.id])

  // A dirty tab closes without a question while another tab has the same buffer.
  const pathsOpenElsewhere = useMemo(() => {
    const counts = new Map<string, number>()
    for (const id of editorInstancesInOrder(tree)) {
      const t = editorTabByInstance(tree, id)
      if (!t) continue
      const path = tabIdToPath(t.tabId)
      counts.set(path, (counts.get(path) ?? 0) + 1)
    }
    const set = new Set<string>()
    for (const [path, n] of counts) if (n > 1) set.add(path)
    return set
  }, [tree])

  const onSelectTab = useCallback((instanceId: string) => {
    const t = group.tabs.find((x) => x.instanceId === instanceId)
    commands.selectTab(t && t.kind === 'editor' ? t.tabId : '', instanceId)
  }, [commands, group.tabs])

  const onCloseTab = useCallback((instanceId: string) => {
    commands.closePane(instanceId)
  }, [commands])

  const onSplit = useCallback((side: SplitSide) => {
    commands.splitGroup(group.id, side)
  }, [commands, group.id])

  const onCloseGroup = useCallback(() => {
    commands.closeGroup(group.id)
  }, [commands, group.id])

  const onActivateGroup = useCallback(() => {
    commands.setActiveGroup(group.id)
  }, [commands, group.id])

  // Else the shared buffer brings the edit back.
  const onDiscardDirty = useCallback((path: string) => {
    commands.acceptDisk(path)
  }, [commands])

  // Through the ref: this component must not render at each keystroke.
  const onSaveTab = useCallback((tabId: string) => {
    const path = tabIdToPath(tabId)
    const file = commands.actions.filesRef.current[path]
    if (!file) return
    void commands.saveFile(path, file.draft ?? file.serverContent ?? '')
  }, [commands])

  // Set during the render, not in an effect: the mounted bodies must not be one frame late.
  const [lastBodies, setLastBodies] = useState<GroupBody[]>([])
  const bodies = groupBodies(group.tabs, group.activeTab, selection.terminalBindings, lastBodies, MAX_MOUNTED_BODIES)
  if (bodies.length !== lastBodies.length || bodies.some(({ key, tab, session }, i) => key !== lastBodies[i].key || tab !== lastBodies[i].tab || session !== lastBodies[i].session)) {
    setLastBodies(bodies)
  }
  const endPark = useCallback((key: string) => setLastBodies((last) => last.filter((body) => body.key !== key)), [])
  // In the order of the tabs: a move in the DOM takes the focus away.
  const mounted = [
    ...group.tabs.flatMap((tab) => bodies.find((body) => body.tab === tab) ?? []),
    ...bodies.filter((body) => body.tab === null),
  ]

  const activeTabNode = group.tabs.find((t) => t.instanceId === group.activeTab) ?? null
  const marker = activeTabNode ? markerFor(activeTabNode.kind, activeTabNode.instanceId) : null
  const activeEditorTab = activeTabNode?.kind === 'editor' ? activeTabNode : null
  const activeView = editorTabView(activeEditorTab)

  return (
    <div
      data-group-id={group.id}
      data-group-active={isActiveGroup || undefined}
      role={isMain ? 'main' : undefined}
      style={sizing}
      className="pane-sheet flex flex-col min-w-0 min-h-0"
    >
      <GroupTabBar
        groupId={group.id}
        region={region}
        tabs={group.tabs}
        activeTab={group.activeTab}
        isActiveGroup={isActiveGroup}
        terminalBindings={selection.terminalBindings}
        pathsOpenElsewhere={pathsOpenElsewhere}
        editorPrefs={{
          previewMode: activeView.previewMode,
          splitDirection: activeView.splitDirection,
          autocompleteEnabled: layout.autocompleteEnabled,
        }}
        onSetView={(patch) => { if (activeEditorTab) commands.setTabView(activeEditorTab.instanceId, patch) }}
        onSetAutocomplete={commands.setAutocomplete}
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onSplit={onSplit}
        onMoveTab={commands.moveTab}
        onPinTab={commands.pinTab}
        onMoveGroup={commands.moveGroup}
        onCloseGroup={onCloseGroup}
        canCloseGroup={canCloseGroup}
        onActivateGroup={onActivateGroup}
        onDiscardDirty={onDiscardDirty}
        onSaveTab={onSaveTab}
      />
      <DropOverlay
        groupId={group.id}
        region={region}
        tabCount={group.tabs.length}
        onMoveTab={commands.moveTab}
        onMoveTabToSplit={commands.moveTabToSplit}
        onMoveGroup={commands.moveGroup}
      >
        {group.tabs.length === 0 && region === 'center' && <EmptyGroup groupId={group.id} />}
        {mounted.map((body) => (
          <MountedBody
            key={body.key}
            body={body}
            isActive={body.tab !== null && body.instanceId === group.activeTab}
            marker={marker}
            onParkEnd={endPark}
          />
        ))}
      </DropOverlay>
    </div>
  )
}
