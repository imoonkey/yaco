import { createContext } from 'react'
import type { ContextMenuHandlers } from './Menu'

export const ExplorerContext = createContext<{
  gitMap: Map<string, string>
  gitFolders: Set<string>
  bindContextMenu: (path: string, type: 'file' | 'dir') => ContextMenuHandlers
  reportContextFolder: (path: string, type: 'file' | 'dir') => void
  onPreviewFile?: (path: string) => void
  onPinFile: (path: string) => void
  pendingNewId: string | null
  cancelCreate: () => void
} | null>(null)
