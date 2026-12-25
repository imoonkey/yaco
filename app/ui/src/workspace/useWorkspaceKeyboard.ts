import { useEffect, useCallback, useRef } from 'react'
import type { UseVoiceReturn } from '../hooks/useVoice'
import type { FileNode } from '../types'
import { writeTextToClipboard } from '../lib/clipboard'
import { isDialogOpen, isTyping } from '../lib/typing'
import { hasChat, toggleAgentView } from '../chat/agentView'
import { splitSideFromGeometry, orthogonalSide } from './panelInstance'
import { centerOf, eachGroup, editorTabsInGroup, tabsInGroup, editorTabView } from './panelLayoutModel'
import type { LayoutNode, TabsNode } from '../hooks/workspaceTypes'
import { useWorkspaceCommands, useWorkspaceSelection, useWorkspaceLayout, useWorkspaceDataContext, useWorkspaceEnv, useOptionalWorkspacePanelResources } from './context'

function findNodeType(nodes: FileNode[] | null, path: string): 'file' | 'dir' | null {
  if (!nodes) return null
  for (const node of nodes) {
    if (node.path === path) return node.type
    const child = node.children ? findNodeType(node.children, path) : null
    if (child) return child
  }
  return null
}

function groupCount(node: LayoutNode): number {
  if (node.kind === 'tabs') return 1
  if (node.kind === 'split') return node.children.reduce((n, c) => n + groupCount(c.node), 0)
  return 0
}

type KeyboardLockHandle = {
  lock?: (keyCodes?: string[]) => Promise<void>
  unlock?: () => void
}

interface UseWorkspaceKeyboardOpts {
  canTogglePreview: boolean
  editorVoiceEligible: boolean
  terminalVoiceEligible: boolean
  recordEditor: () => void
  recordTerminal: () => void
  voice: Pick<UseVoiceReturn, 'state' | 'stop' | 'record' | 'capability'>
  onToggleTextSearch: () => void
  onToggleShortcutSheet: () => void
}

export function useWorkspaceKeyboard(opts: UseWorkspaceKeyboardOpts) {
  const {
    canTogglePreview,
    editorVoiceEligible,
    terminalVoiceEligible,
    recordEditor,
    recordTerminal,
    voice,
    onToggleTextSearch,
    onToggleShortcutSheet,
  } = opts

  const commands = useWorkspaceCommands()
  const actions = commands.actions
  const setFocusTarget = commands.setFocusTarget
  const closeFocusedSurface = commands.closeFocusedSurface
  const toggleTasks = commands.toggleTasks
  const toggleDock = commands.toggleDock
  const toggleActivity = commands.toggleActivity
  const splitGroup = commands.splitGroup
  const setTabView = commands.setTabView
  const saveFile = commands.saveFile
  const closeGroup = commands.closeGroup
  const focusPane = commands.focusPane
  const setActiveGroup = commands.setActiveGroup
  const openRow = commands.openRow
  const openToSide = commands.openToSide
  const setShowSearch = commands.actions.setShowSearch
  const { activeSession, activeGroupId, activeEditorTab, activeEditorTabId, focusedPane, focusTarget, explorerFocusedPath, showSearch } = useWorkspaceSelection()
  const { orderedSessions } = useWorkspaceDataContext().sessions
  const { panelLayout } = useWorkspaceLayout()
  const { isMobile } = useWorkspaceEnv().viewport
  // For Cmd+Enter: the explorer reports a focused path for a folder too, which must not open in an
  // editor.
  const fileTree = useOptionalWorkspacePanelResources()?.fileTree.data ?? null

  // No timer: the next key completes or cancels it.
  const chordPendingRef = useRef(false)

  const getKeyboardLock = useCallback((): KeyboardLockHandle | null => {
    if (!window.isSecureContext) return null
    const keyboard = (navigator as Navigator & { keyboard?: KeyboardLockHandle }).keyboard
    if (!keyboard?.lock || !keyboard.unlock) return null
    return keyboard
  }, [])

  const lockCloseShortcut = useCallback(async () => {
    const keyboard = getKeyboardLock()
    if (!keyboard?.lock) return
    try {
      await keyboard.lock(['KeyW'])
    } catch {
      // Browser support varies
    }
  }, [getKeyboardLock])

  const unlockCloseShortcut = useCallback(() => {
    const keyboard = getKeyboardLock()
    keyboard?.unlock?.()
  }, [getKeyboardLock])

  useEffect(() => {
    const splitFocusedPane = (orthogonal: boolean) => {
      if (focusedPane.kind !== 'editor' && focusedPane.kind !== 'terminal' && focusedPane.kind !== 'tasks') return
      const el = document.querySelector<HTMLElement>(`[data-instance-id="${focusedPane.instanceId}"]`)
      if (!el) return
      const base = splitSideFromGeometry(el.offsetWidth, el.offsetHeight)
      const side = orthogonal ? orthogonalSide(base) : base
      splitGroup(activeGroupId, side)
    }

    const focusNextGroup = (step: 1 | -1) => {
      const center = centerOf(panelLayout.desktop)
      if (!center) return
      const groups: TabsNode[] = []
      eachGroup(center, (g) => groups.push(g))
      const group = groups.at((groups.findIndex((g) => g.id === activeGroupId) + step) % groups.length)
      if (!group) return
      const tab = group.tabs.find((t) => t.instanceId === group.activeTab)
      if (tab) focusPane(tab.kind, tab.instanceId)
      else {
        setActiveGroup(group.id)
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur() // Else the keys still go to the old pane.
      }
    }

    const handler = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase()
      // Any other key cancels the prefix and does its own work. A modifier alone is the start of
      // the next key.
      if (chordPendingRef.current && !['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) {
        chordPendingRef.current = false
        if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'Backslash') {
          e.preventDefault()
          e.stopPropagation()
          splitFocusedPane(true)
          return
        }
        if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          e.preventDefault()
          e.stopPropagation()
          if (!isDialogOpen()) focusNextGroup(e.key === 'ArrowRight' ? 1 : -1)
          return
        }
      }
      if (e.metaKey && e.ctrlKey && !e.shiftKey && !e.altKey && /^Digit[1-9]$/.test(e.code)) {
        e.preventDefault()
        e.stopPropagation()
        const target = orderedSessions[Number(e.code.slice(5)) - 1]
        if (target) {
          openRow(target)
          if (isMobile) actions.setMobilePane('terminal')
        }
        return
      }
      if (e.metaKey && e.ctrlKey && !e.shiftKey && !e.altKey
          && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const openTabIds = editorTabsInGroup(panelLayout.desktop, activeGroupId).flatMap((t) => (t.kind === 'editor' ? [t.tabId] : []))
        if (openTabIds.length === 0) return
        e.preventDefault()
        e.stopPropagation()
        const cur = activeEditorTabId ? openTabIds.indexOf(activeEditorTabId) : -1
        const next = cur === -1
          ? (e.key === 'ArrowRight' ? 0 : openTabIds.length - 1)
          : e.key === 'ArrowRight'
            ? (cur + 1) % openTabIds.length
            : (cur - 1 + openTabIds.length) % openTabIds.length
        actions.setActiveTab(openTabIds[next])
        setFocusTarget('editor')
        if (isMobile) actions.setMobilePane('editor')
        return
      }
      if (e.metaKey && e.ctrlKey && !e.shiftKey && !e.altKey
          && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        if (orderedSessions.length === 0) return
        e.preventDefault()
        e.stopPropagation()
        const cur = orderedSessions.findIndex(s => s.name === activeSession)
        const next = cur === -1
          ? (e.key === 'ArrowDown' ? 0 : orderedSessions.length - 1)
          : e.key === 'ArrowDown'
            ? (cur + 1) % orderedSessions.length
            : (cur - 1 + orderedSessions.length) % orderedSessions.length
        openRow(orderedSessions[next])
        if (isMobile) actions.setMobilePane('terminal')
        return
      }
      if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'Backslash') {
        e.preventDefault()
        e.stopPropagation()
        splitFocusedPane(false)
        return
      }
      if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'KeyK') {
        e.preventDefault()
        e.stopPropagation()
        chordPendingRef.current = true
        return
      }
      if (!showSearch && !isTyping() && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
          && e.key === 'Enter' && focusTarget === 'explorer' && explorerFocusedPath
          && findNodeType(fileTree, explorerFocusedPath) === 'file') {
        e.preventDefault()
        e.stopPropagation()
        openToSide(explorerFocusedPath)
        return
      }
      if (e.metaKey && e.shiftKey && !e.ctrlKey && !e.altKey && key === 'b') {
        e.preventDefault()
        e.stopPropagation()
        toggleActivity()
        return
      }
      if (e.metaKey && e.shiftKey && !e.ctrlKey && !e.altKey && key === 't') {
        e.preventDefault()
        e.stopPropagation()
        toggleTasks()
        return
      }
      if (e.metaKey && e.shiftKey && !e.ctrlKey && !e.altKey && key === 'f') {
        e.preventDefault()
        e.stopPropagation()
        onToggleTextSearch()
        return
      }
      if (e.metaKey && !e.shiftKey && !e.ctrlKey && !e.altKey && key === 'b') {
        e.preventDefault()
        e.stopPropagation()
        toggleDock()
        return
      }
      // Cmd+J: chat or terminal, for all agent panes. A shell has no chat.
      if (e.metaKey && !e.shiftKey && !e.ctrlKey && !e.altKey && key === 'j') {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat && hasChat(orderedSessions.find(s => s.name === activeSession)?.provider)) {
          toggleAgentView(isMobile)
        }
        return
      }
      if (e.metaKey && !e.shiftKey && !e.ctrlKey && !e.altKey && key === 'p') {
        e.preventDefault()
        e.stopImmediatePropagation()
        e.stopPropagation()
        setShowSearch(v => !v)
        return
      }
      // The editor saves by itself. This is for the explorer and the preview, where the browser would
      // offer to save the page.
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && key === 's' && (focusTarget === 'editor' || focusTarget === 'explorer') && !isTyping()) {
        e.preventDefault()
        e.stopPropagation()
        if (document.activeElement?.closest('[role="dialog"]')) return
        const draft = activeEditorTabId && actions.filesRef.current[activeEditorTabId]?.draft
        if (activeEditorTabId && draft != null) void saveFile(activeEditorTabId, draft)
        return
      }
      if (!showSearch && !isTyping() && e.metaKey && !e.ctrlKey && !e.altKey && key === 'c' && focusTarget === 'explorer' && explorerFocusedPath) {
        e.preventDefault()
        e.stopPropagation()
        void writeTextToClipboard(explorerFocusedPath)
        return
      }
      if (e.metaKey && e.shiftKey && !e.ctrlKey && !e.altKey && key === 'v' && canTogglePreview) {
        e.preventDefault()
        e.stopPropagation()
        const cycle = { edit: 'split', split: 'preview', preview: 'edit' } as const
        // The tab that `canTogglePreview` looks at, not the last used editor, which can be another
        // one.
        if (activeEditorTab) {
          const current = editorTabView(activeEditorTab).previewMode
          setTabView(activeEditorTab.instanceId, { previewMode: cycle[current] })
        }
        return
      }
      // An empty group closes itself, but the last one stays.
      if (e.metaKey && !e.ctrlKey && !e.altKey && key === 'w') {
        const groupEmpty = tabsInGroup(panelLayout.desktop, activeGroupId).length === 0
        if (!showSearch && groupEmpty && groupCount(panelLayout.desktop) > 1) {
          e.preventDefault()
          e.stopPropagation()
          closeGroup(activeGroupId)
          return
        }
        if (closeFocusedSurface()) {
          e.preventDefault()
          e.stopPropagation()
        }
        return
      }
      if (e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = (e.target as HTMLElement).tagName
        const editable = (e.target as HTMLElement).isContentEditable
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && !editable) {
          e.preventDefault()
          onToggleShortcutSheet()
          return
        }
      }
      if ((key === 'v' && !e.metaKey && e.ctrlKey && !e.altKey && e.shiftKey) || e.key === 'F5') {
        e.preventDefault()
        const vs = voice.state
        if (vs === 'recording') {
          voice.stop()
        } else if (vs === 'requesting_permission' || vs === 'transcribing') {
          // a take is already in flight — ignore
        } else if (vs === 'composing' || vs === 'recoverable' || vs === 'error') {
          voice.record()
        } else if (vs === 'idle' && voice.capability.status === 'ready') {
          if (editorVoiceEligible && focusTarget === 'editor') {
            recordEditor()
          } else if (terminalVoiceEligible) {
            recordTerminal()
          }
        }
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [actions, activeSession, activeEditorTab, activeEditorTabId, activeGroupId, panelLayout, canTogglePreview, closeFocusedSurface, closeGroup, openRow, editorVoiceEligible, explorerFocusedPath, fileTree, focusedPane, focusPane, focusTarget, openToSide, setActiveGroup, recordEditor, recordTerminal, isMobile, orderedSessions, saveFile, setTabView, onToggleShortcutSheet, onToggleTextSearch, showSearch, splitGroup, terminalVoiceEligible, toggleActivity, toggleDock, toggleTasks, voice, setFocusTarget, setShowSearch])

  useEffect(() => {
    const handleBlur = () => { unlockCloseShortcut() }
    const handleVisibilityChange = () => {
      if (document.hidden) unlockCloseShortcut()
    }
    window.addEventListener('blur', handleBlur)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.removeEventListener('blur', handleBlur)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      unlockCloseShortcut()
    }
  }, [unlockCloseShortcut])

  return { lockCloseShortcut }
}
