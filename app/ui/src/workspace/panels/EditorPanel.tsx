import { useCallback, useMemo, useState } from 'react'
import { diffTabId, isDiffTab, isFileTab, parseDiffTab } from '../../hooks/workspaceTypes'
import { editorTabByInstance } from '../../hooks/useLayoutState'
import { editorTabView } from '../panelLayoutModel'
import { fetchGitCompare } from '../../hooks/useApi'
import { useSignalCount } from '../../hooks/useSSE'
import { useSteadyLoad } from '../../hooks/useSteadyLoad'
import type { GitChange } from '../../types'
import type { DiffFiles } from '../diff/DiffTab'
import {
  useWorkspaceEnv, useWorkspaceDataContext, useWorkspaceSelection,
  useWorkspaceEditorBuffers, useWorkspaceEditorTabs,
  useWorkspaceLayout, useWorkspaceCommands, useWorkspaceVoiceSurface,
} from '../context'
import { filesIn } from '../../chat/filePaths'
import { useFileRefs } from '../../chat/useFileRefs'
import { fetchIndex } from '../quickOpenIndex'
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

  const diffPath = parsedDiff?.path
  const compareBase = parsedDiff?.base
  const compareHead = parsedDiff?.compare
  const isCompareDiff = !!(compareBase && compareHead)
  const { changes } = data.git
  const [compareList, setCompareList] = useState<{ key: string; files: GitChange[] } | null>(null)

  // A merge or a commit can change the list and leave the git status equal.
  const signal = useSignalCount('git', { project: projectName, worktree: worktree ?? null })
  useSteadyLoad(isCompareDiff && projectName ? `${projectName}:${worktree ?? ''}:${compareBase}:${compareHead}` : null, async isCurrent => {
    const files = await fetchGitCompare(projectName, compareBase!, compareHead!, worktree).then(result => result.files, () => [])
    if (isCurrent()) setCompareList({ key: `${compareBase}:${compareHead}`, files })
  }, changes, signal)

  const navigateDiffFile = useCallback((path: string) => {
    actions.openPreviewDiffTabByIdIn(instanceId, diffTabId(path, compareBase, compareHead))
    commands.focusPane('editor', instanceId)
  }, [compareBase, compareHead, actions, commands, instanceId])

  const diffFiles = useMemo<DiffFiles | undefined>(() => {
    if (!diffPath) return undefined
    const compared = compareList?.key === `${compareBase}:${compareHead}` ? compareList.files : []
    return {
      refs: isCompareDiff ? { base: compareBase, compare: compareHead } : undefined,
      files: (isCompareDiff ? compared : changes).filter(({ path }) => !path.endsWith('/')),
      currentPath: diffPath,
      onNavigate: navigateDiffFile,
    }
  }, [diffPath, isCompareDiff, compareBase, compareHead, compareList, changes, navigateDiffFile])

  const handleOpenDiffFile = useCallback((path: string, line?: number) => {
    if (line === undefined) commands.openFile(path)
    else commands.openFileAtLine(path, line)
  }, [commands])

  const handleFocusEditor = useCallback(() => commands.focusPane('editor', instanceId), [commands, instanceId])
  const handleCloseTab = useCallback(() => commands.closePane(instanceId), [commands, instanceId])
  const handleNavigateDir = useCallback(async (dir: string) => {
    commands.expandFolderInFiles(dir)
  }, [commands])

  const place = useMemo(() => (activeFilePath
    ? { root: effectivePath, folder: `${effectivePath}/${activeFilePath}`.replace(/\/[^/]*$/, '') } : undefined), [effectivePath, activeFilePath])
  const fileRefs = useFileRefs(place, async ({ root }) => filesIn(root, await fetchIndex(projectName, false, undefined, worktree)))

  // The same file can be open in two panes, and only the one that the request names may take it.
  const myJump = jumpRequest && jumpRequest.path === activeFilePath
    && (jumpRequest.line === undefined && !jumpRequest.anchor ? selection.activeEditorId : jumpRequest.instanceId) === instanceId ? jumpRequest : null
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
      onQuote={voice.quote}
      fileRefs={fileRefs}
      onNavigateToFile={commands.followLink}
      onNavigateDir={handleNavigateDir}
      onFocusEditor={handleFocusEditor}
      onCloseTab={handleCloseTab}
      onFindFile={commands.showQuickOpen}
      onOpenDiffFile={handleOpenDiffFile}
      diffFiles={diffFiles}
    />
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export const editorPanelDef: PanelDefinition = {
  ...PANEL_META.editor,
  Component: EditorPanel,
}
