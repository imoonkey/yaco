import { useCallback, useRef, useEffect, useLayoutEffect, useMemo } from 'react'
import {
  type PersistedDraftsByWorktree, type PersistedDraftEntry, type FileState, type LayoutNode, type EditorTabView,
  isFileTab,
} from './workspaceTypes'
import { isBinaryPreviewFile } from '../lib/binaryFiles'
import { usePersistence } from './usePersistence'
import { useFileState } from './useFileState'
import { useLayoutState, editorTabByInstance } from './useLayoutState'
import { editorTabPaths, editorInstancesInOrder, groupOf, tabIdToPath } from '../workspace/panelLayoutModel'

/** JSON and not a join: a path can hold a space. */
export function keepPathsSignature(paths: string[]): string {
  return JSON.stringify([...paths].sort())
}

export function parseKeepPaths(sig: string): Set<string> {
  return new Set<string>(JSON.parse(sig) as string[])
}

function serializeBucket(files: Record<string, FileState>): Record<string, PersistedDraftEntry> {
  const out: Record<string, PersistedDraftEntry> = {}
  for (const [path, state] of Object.entries(files)) {
    if (!isFileTab(path)) continue
    if (state.draft != null || state.viewportLine > 1) {
      out[path] = {
        draft: state.draft,
        baseRevision: state.baseRevision,
        viewportLine: state.viewportLine,
        updatedAt: state.editedAt || Date.now(),
        ...((state.status === 'conflict' || state.status === 'missing') && { isOnlyHere: true }),
      }
    }
  }
  return out
}

export function useWorkspaceState(projectName: string, projectPath: string, worktree?: string | null) {
  const { initialLayout, initialDraftsByWorktree, bindSnapshots, scheduleLayoutSave, scheduleDraftsSave } = usePersistence(projectName, projectPath)

  const initialOpenTabs = useMemo(() => editorTabPaths(initialLayout.panelLayout.desktop), [initialLayout.panelLayout.desktop])

  const openTabsRef = useRef(initialOpenTabs)

  const {
    files, filesRef, filesByWorktree, filesByWorktreeRef, dirtyTabs, conflictTabs,
    gcBuffers,
    fetchForTab, retargetFile, removeFilesUnder, dropDraft,
    updateDraft, updateViewport,
    save, forceSave, acceptDisk,
  } = useFileState(projectName, projectPath, worktree, initialDraftsByWorktree, initialOpenTabs, openTabsRef)

  const dirtyPathsRef = useRef<ReadonlySet<string>>(dirtyTabs)
  useEffect(() => { dirtyPathsRef.current = dirtyTabs })

  const ls = useLayoutState(initialLayout, dirtyPathsRef)
  const {
    openTab,
    openRoutedTab,
    openRoutedPreviewTab,
    resolveEditorTarget,
    resolveLinkGroup,
    newCenterGroup,
    panelLayout,
    pinTab,
    retargetPaths: retargetLayoutPaths,
    closeTabsUnder,
    addRecentFile,
  } = ls

  const layoutValue = {
    terminalBindings: ls.terminalBindings,
    editorMru: ls.editorMru, terminalMru: ls.terminalMru, activeGroupId: ls.activeGroupId,
    mobilePane: ls.mobilePane, layout: ls.layout, panelLayout: ls.panelLayout, recentFiles: ls.recentFiles,
  }
  const layoutRef = useRef(layoutValue)

  // EVERY bucket, also of a worktree in the background. An empty one stays as `{}`, so that its
  // cleared drafts are deleted.
  const snapshotDrafts = useCallback((): PersistedDraftsByWorktree => {
    const out: PersistedDraftsByWorktree = {}
    for (const [key, bucket] of Object.entries(filesByWorktreeRef.current)) {
      out[key] = serializeBucket(bucket)
    }
    return out
  }, [filesByWorktreeRef])

  const openFileTabsSig = useMemo(() => keepPathsSignature(editorTabPaths(ls.panelLayout.desktop)), [ls.panelLayout.desktop])
  const openFileTabSet = useMemo(
    () => parseKeepPaths(openFileTabsSig), [openFileTabsSig],
  )

  useEffect(() => {
    openTabsRef.current = [...openFileTabSet]
    layoutRef.current = layoutValue
  })

  useEffect(() => { gcBuffers(openFileTabSet) }, [openFileTabSet, dirtyTabs, gcBuffers])

  useEffect(() => {
    bindSnapshots({
      layoutRef: () => layoutRef.current,
      draftsRef: snapshotDrafts,
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    scheduleLayoutSave()
  }, [ls.terminalBindings, ls.editorMru, ls.terminalMru, ls.activeGroupId, ls.mobilePane, ls.layout, ls.panelLayout, ls.recentFiles, scheduleLayoutSave])

  // Not `files`: a save that ends in a worktree in the background changes only its bucket, and the
  // cleared draft would come back after a crash.
  useEffect(() => {
    scheduleDraftsSave()
  }, [filesByWorktree, scheduleDraftsSave])

  const openFileInGroup = useCallback((groupId: string, path: string, view?: Partial<EditorTabView>): string | null => {
    if (!isFileTab(path)) return null
    const instanceId = openTab(groupId, path, view)
    addRecentFile(path)
    if (!isBinaryPreviewFile(path)) fetchForTab(path)
    return instanceId
  }, [openTab, addRecentFile, fetchForTab])

  const openFileRouted = useCallback((path: string) => {
    if (!isFileTab(path)) return
    openRoutedTab(path)
    addRecentFile(path)
    if (!isBinaryPreviewFile(path)) fetchForTab(path)
  }, [openRoutedTab, addRecentFile, fetchForTab])

  const previewFileRouted = useCallback((path: string) => {
    if (!isFileTab(path)) return
    const loaded = filesRef.current[path]?.serverContent != null
    openRoutedPreviewTab(path)
    addRecentFile(path)
    if (!loaded && !isBinaryPreviewFile(path)) fetchForTab(path)
  }, [openRoutedPreviewTab, addRecentFile, fetchForTab, filesRef])

  const openFileAtLineRouted = useCallback((path: string, view?: Partial<EditorTabView>): string | null => {
    if (!isFileTab(path)) return null
    const target = resolveEditorTarget()
    const groupId = 'groupId' in target ? target.groupId : newCenterGroup()
    return openFileInGroup(groupId, path, view)
  }, [resolveEditorTarget, newCenterGroup, openFileInGroup])

  const openLinkRouted = useCallback((path: string, view?: Partial<EditorTabView>): string | null => {
    const groupId = resolveLinkGroup()
    return groupId ? openFileInGroup(groupId, path, view) : openFileAtLineRouted(path, view)
  }, [resolveLinkGroup, openFileInGroup, openFileAtLineRouted])

  const pinPreviewsOnPath = useCallback((path: string) => {
    const tree: LayoutNode = panelLayout.desktop
    for (const id of editorInstancesInOrder(tree)) {
      const tab = editorTabByInstance(tree, id)
      if (tab && tab.kind === 'editor' && tab.preview && tabIdToPath(tab.tabId) === path) {
        const g = groupOf(tree, id)
        if (g) pinTab(g, id)
      }
    }
  }, [panelLayout.desktop, pinTab])

  const updateFileDraft = useCallback((path: string, draft: string) => {
    if (!isFileTab(path)) return
    pinPreviewsOnPath(path)
    updateDraft(path, draft)
  }, [pinPreviewsOnPath, updateDraft])

  const updateFileViewport = useCallback((path: string, line: number) => {
    if (!isFileTab(path)) return
    updateViewport(path, line)
  }, [updateViewport])

  const saveFile = useCallback(async (path: string, content: string): Promise<{ conflict: boolean }> => {
    if (!isFileTab(path)) return { conflict: false }
    return save(path, content)
  }, [save])

  const wrappedForceSave = useCallback(async (path: string, content: string) => {
    if (!isFileTab(path)) return
    return forceSave(path, content)
  }, [forceSave])

  const wrappedAcceptDisk = useCallback((path: string, offerUndo?: boolean) => {
    if (!isFileTab(path)) return
    acceptDisk(path, offerUndo)
  }, [acceptDisk])

  // For an answer of the server that comes after a switch: the tabs show the files of that worktree
  // only.
  const worktreeRef = useRef(worktree)
  useLayoutEffect(() => { worktreeRef.current = worktree })
  const onScreen = useCallback((wt: string | null) => (worktreeRef.current ?? null) === wt, [])

  const retargetPaths = useCallback((oldPath: string, newPath: string, wt: string | null): boolean => {
    retargetFile(oldPath, newPath, wt)
    if (!onScreen(wt)) return false
    retargetLayoutPaths(oldPath, newPath)
    return true
  }, [retargetLayoutPaths, retargetFile, onScreen])

  const onDeletePath = useCallback((path: string, wt: string | null): boolean => {
    removeFilesUnder(path, wt)
    if (!onScreen(wt)) return false
    closeTabsUnder(path)
    return true
  }, [closeTabsUnder, removeFilesUnder, onScreen])

  return {
    activeGroupId: ls.activeGroupId,
    activeEditorTab: ls.activeEditorTab,
    activeEditorTabId: ls.activeEditorTabId,
    activeSession: ls.activeSession,
    activeEditorId: ls.activeEditorId,
    activeTerminalId: ls.activeTerminalId,
    terminalBindings: ls.terminalBindings,
    focusedPane: ls.focusedPane,
    mobilePane: ls.mobilePane,
    mobileBack: ls.mobileBack,
    layout: ls.layout,
    panelLayout: ls.panelLayout,
    setPanelLayout: ls.setPanelLayout,
    files,
    filesRef,
    filesByWorktree,
    dropDraft,
    dirtyTabs,
    conflictTabs,
    recentFiles: ls.recentFiles,
    setMobilePane: ls.setMobilePane,
    updateLayout: ls.updateLayout,
    saveFile,
    forceSave: wrappedForceSave,
    acceptDisk: wrappedAcceptDisk,
    updateFileDraft,
    updateFileViewport,
    retargetPaths,
    onDeletePath,
    openFileInGroup,
    previewDiffInGroup: ls.openPreviewTab,
    openFileRouted,
    previewFileRouted,
    openDiffRouted: ls.openRoutedTab,
    previewDiffRouted: ls.openRoutedPreviewTab,
    openBoundTerminalRouted: ls.openRoutedBoundTerminalTab,
    openFileAtLineRouted,
    openLinkRouted,
    toggleSeparateKinds: ls.toggleSeparateKinds,
    openTasksTab: ls.openTasksTab,
    openBoundTerminalTab: ls.openBoundTerminalTab,
    pinTab: ls.pinTab,
    setTabView: ls.setTabView,
    closeGroupTab: ls.closeGroupTab,
    closeGroup: ls.closeGroup,
    setActiveGroupTab: ls.setActiveGroupTab,
    setActiveGroup: ls.setActiveGroup,
    splitGroup: ls.splitGroup,
    moveTab: ls.moveTab,
    moveTabToSplit: ls.moveTabToSplit,
    moveGroup: ls.moveGroup,
    focusPane: ls.focusPane,
    bindTerminal: ls.bindTerminal,
    movePane: ls.movePane,
    moveLeafToEdge: ls.moveLeafToEdge,
    resolveTarget: ls.resolveTarget,
    groupForInstance: ls.groupForInstance,
  }
}
