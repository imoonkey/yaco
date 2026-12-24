import { useCallback, useEffect, useMemo, useState } from 'react'
import { isDiffTab, isFileTab, parseDiffTab } from '../../hooks/workspaceTypes'
import { editorTabByInstance } from '../../hooks/useLayoutState'
import { editorTabView } from '../panelLayoutModel'
import { fetchGitCompare } from '../../hooks/useApi'
import type { GitChange } from '../../types'
import type { CompareContext } from '../diff/DiffTab'
import {
  useWorkspaceEnv, useWorkspaceDataContext, useWorkspaceSelection,
  useWorkspaceEditorBuffers, useWorkspaceEditorTabs,
  useWorkspaceLayout, useWorkspaceCommands, useWorkspaceVoiceSurface,
} from '../context'
import { usePanelInstance } from '../panelInstance'
import { useWorkspaceDiff } from '../useWorkspaceDiff'
import { WorkspaceEditorColumn } from '../WorkspaceEditorColumn'
import { PANEL_META } from '../panelMeta'
import type { PanelDefinition } from '../panelRegistry'

type TargetedInsert = { text: string; key: number; instanceId?: string; filePath?: string }

export function EditorPanel() {
  const env = useWorkspaceEnv()
  const data = useWorkspaceDataContext()
  const selection = useWorkspaceSelection()
  const { files, jumpRequest } = useWorkspaceEditorBuffers()
  const { conflictTabs } = useWorkspaceEditorTabs()
  const { layout, panelLayout } = useWorkspaceLayout()
  const commands = useWorkspaceCommands()
  const voice = useWorkspaceVoiceSurface()
  const actions = commands.actions

  const { name: projectName, worktree, effectivePath } = env.project
  const { isMobile } = env.viewport
  const tree = panelLayout.desktop
  // Without a PanelHost, as in a test, it is the active editor.
  const instanceId = usePanelInstance()?.instanceId ?? selection.activeEditorId
  const myTab = editorTabByInstance(tree, instanceId)
  const activeTab = myTab?.tabId ?? null
  const { previewMode, splitDirection, splitSize } = editorTabView(myTab)
  const { autocompleteEnabled } = layout
  const activeFilePath = isFileTab(activeTab) ? activeTab : null
  const activeFileState = activeFilePath ? files[activeFilePath] : null
  const activeFileContent = activeFileState?.draft ?? activeFileState?.serverContent ?? null
  const activeDiffTab = isDiffTab(activeTab)
  const parsedDiff = activeDiffTab && activeTab ? parseDiffTab(activeTab) : null
  const activeDiffPath = parsedDiff?.path ?? null

  const { activeDiff, editorDiffHunks } = useWorkspaceDiff({
    activeDiffPath, activeFilePath, projectName, worktree,
    activeFileContent, gitData: data.git,
    compareBase: parsedDiff?.base, compareHead: parsedDiff?.compare,
  })

  const isCompareDiff = !!(parsedDiff?.base && parsedDiff?.compare)
  const compareBase = parsedDiff?.base
  const compareHead = parsedDiff?.compare
  const [compareList, setCompareList] = useState<{ key: string; files: GitChange[] } | null>(null)

  useEffect(() => {
    if (!isCompareDiff || !compareBase || !compareHead || !projectName) return
    const key = `${compareBase}:${compareHead}`
    const controller = new AbortController()
    fetchGitCompare(projectName, compareBase, compareHead, worktree)
      .then(result => { if (!controller.signal.aborted) setCompareList({ key, files: result.files }) })
      .catch(() => { if (!controller.signal.aborted) setCompareList({ key, files: [] }) })
    return () => controller.abort()
  }, [isCompareDiff, compareBase, compareHead, projectName, worktree])

  const compareFiles = useMemo(() => {
    if (!compareBase || !compareHead) return []
    return compareList?.key === `${compareBase}:${compareHead}` ? compareList.files : []
  }, [compareList, compareBase, compareHead])

  const navigateCompareFile = useCallback((path: string) => {
    if (!compareBase || !compareHead) return
    const tabId = `diff:${path}?base=${encodeURIComponent(compareBase)}&compare=${encodeURIComponent(compareHead)}`
    // In the group of this pane, which need not be the active one.
    actions.openPreviewDiffTabByIdIn(instanceId, tabId)
    commands.focusPane('editor', instanceId)
  }, [compareBase, compareHead, actions, commands, instanceId])

  const compareContext = useMemo<CompareContext | undefined>(() => {
    if (!isCompareDiff || !compareBase || !compareHead || !parsedDiff) return undefined
    return {
      base: compareBase,
      compare: compareHead,
      files: compareFiles,
      currentPath: parsedDiff.path,
      onNavigate: navigateCompareFile,
    }
  }, [isCompareDiff, compareBase, compareHead, parsedDiff, compareFiles, navigateCompareFile])

  const handleFocusEditor = useCallback(() => commands.focusPane('editor', instanceId), [commands, instanceId])
  const handleCloseTab = useCallback(() => commands.closePane(instanceId), [commands, instanceId])
  const handleNavigateDir = useCallback(async (dir: string) => {
    commands.expandFolderInFiles(dir)
  }, [commands])

  // The same file can be open in two panes, and only the one that the request names may take it.
  const myJump = jumpRequest && jumpRequest.path === activeFilePath
    && jumpRequest.instanceId === instanceId ? jumpRequest : null
  const insert = voice.editorInsert as TargetedInsert | null
  const myInsert = insert && insert.instanceId === instanceId && insert.filePath === activeTab ? insert : null

  return (
    <WorkspaceEditorColumn
      activeTab={activeTab}
      conflictTabs={conflictTabs}
      files={files}
      layout={{ previewMode, splitDirection, splitSize, autocompleteEnabled }}
      isMobile={isMobile}
      activeDiff={activeDiff}
      editorDiffHunks={editorDiffHunks}
      jumpRequest={myJump}
      editorInsert={myInsert}
      projectName={projectName}
      worktree={worktree}
      rootPath={effectivePath}
      instanceId={instanceId}
      onSetView={(patch) => commands.setTabView(instanceId, patch)}
      onSaveFile={commands.saveFile}
      onForceSave={commands.forceSave}
      onAcceptDisk={(path) => commands.acceptDisk(path, true)}
      onUpdateDraft={commands.updateDraft}
      onUpdateViewport={commands.updateViewport}
      onSetJumpRequest={actions.setJumpRequest}
      onNavigateToFile={commands.openFile}
      onNavigateDir={handleNavigateDir}
      onFocusEditor={handleFocusEditor}
      onCloseTab={handleCloseTab}
      compareContext={compareContext}
    />
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export const editorPanelDef: PanelDefinition = {
  ...PANEL_META.editor,
  Component: EditorPanel,
}
