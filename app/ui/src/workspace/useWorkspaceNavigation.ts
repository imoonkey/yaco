import { useCallback } from 'react'
import type { FileExplorerHandle } from '../components/FileExplorer'
import { useWorkspaceCommands, useWorkspaceLayout } from './context'

interface UseWorkspaceNavigationOpts {
  // File-tree primitives stay screen-owned until FilesPanel takes them (phase 3).
  expandDir: (path: string) => Promise<void>
  explorerRef: React.RefObject<FileExplorerHandle | null>
}

export function useWorkspaceNavigation(opts: UseWorkspaceNavigationOpts) {
  const { expandDir, explorerRef } = opts
  const commands = useWorkspaceCommands()
  const { showSidebar, showExplorer } = useWorkspaceLayout().layout
  const actions = commands.actions
  const setSelectedFilePath = commands.setSelectedFilePath
  const setFocusTarget = commands.setFocusTarget

  const openFileFromExplorer = useCallback((path: string) => {
    actions.openFileTab(path)
    setSelectedFilePath(path)
    setFocusTarget('explorer')
    actions.setMobilePane('editor')
  }, [actions, setSelectedFilePath, setFocusTarget])

  const openPreviewFromExplorer = useCallback((path: string) => {
    actions.openPreviewTab(path)
    setSelectedFilePath(path)
    setFocusTarget('explorer')
    actions.setMobilePane('editor')
  }, [actions, setSelectedFilePath, setFocusTarget])

  /** Load all parent directories from the server so their children are available in the tree */
  const revealInExplorer = useCallback(async (filePath: string) => {
    const parts = filePath.split('/')
    for (let i = 1; i < parts.length; i++) {
      await expandDir(parts.slice(0, i).join('/'))
    }
  }, [expandDir])

  const handleExpandFolder = useCallback(async (folderPath: string) => {
    // Load parent dirs + target dir from server so children are in the tree
    const parts = folderPath.split('/')
    for (let i = 1; i <= parts.length; i++) {
      await expandDir(parts.slice(0, i).join('/'))
    }
    if (!showSidebar || !showExplorer) {
      actions.updateLayout({ showSidebar: true, showExplorer: true })
      requestAnimationFrame(() => explorerRef.current?.expandToPath(folderPath))
    } else {
      explorerRef.current?.expandToPath(folderPath)
    }
  }, [showSidebar, showExplorer, actions, explorerRef, expandDir])

  return {
    openFileFromExplorer,
    openPreviewFromExplorer,
    handleExpandFolder,
    revealInExplorer,
  }
}
