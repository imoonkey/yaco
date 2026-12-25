import { useCallback, useEffect } from 'react'
import { dictate } from '../chat/dictation'
import { chatOwner } from '../chat/sessionStore'
import type { UseVoiceReturn, VoiceTargetContext } from '../hooks/useVoice'
import type { LayoutNode, PreviewMode } from '../hooks/workspaceTypes'
import { newRequestKey } from '../lib/takeRequest'
import type { InsertRequest } from './context'
import { isEditorVoiceEligible, editorVoiceTab } from '../components/GlobalVoiceControl'

/** Only the pane with this `instanceId` takes the text, and an editor only while it shows
 * `filePath`. */
export type VoiceInsert = InsertRequest & { instanceId: string; filePath?: string }

interface UseWorkspaceVoiceOpts {
  voice: UseVoiceReturn
  activeEditorId: string
  activeTerminalId: string | null
  activeFilePath: string | null
  attachedSession: string | null
  activeDiffTab: boolean
  isPreviewable: boolean
  activePreviewMode: PreviewMode
  // The editor is behind the tasks, so its take is lost.
  showingTasks: boolean
  tree: LayoutNode
  terminalBindings: Record<string, string>
  /** The pane of this session shows Chat, not a terminal. */
  inChat: (sessionName: string) => boolean
  setEditorInsert: (v: VoiceInsert | null) => void
  setTerminalSend: (v: VoiceInsert | null) => void
  showTerminal: (sessionName: string) => void
  showEditor: (filePath: string, instanceId: string) => void
}

/** Never where no Editor is mounted: not in a diff, a preview or behind the tasks. */
function editorTargetValid(
  tree: LayoutNode, id: string, filePath: string | undefined, showingTasks: boolean,
): boolean {
  if (!filePath) return false
  const tab = editorVoiceTab(tree, id)
  if (!isEditorVoiceEligible(tab, showingTasks)) return false
  return tab?.kind === 'editor' && tab.tabId === filePath
}

export function useWorkspaceVoice(opts: UseWorkspaceVoiceOpts) {
  const {
    voice, activeEditorId, activeTerminalId, activeFilePath, attachedSession,
    activeDiffTab, isPreviewable, activePreviewMode, showingTasks,
    tree, terminalBindings, inChat,
    setEditorInsert, setTerminalSend, showTerminal, showEditor,
  } = opts

  const editorVoiceEligible = !!activeFilePath && !activeDiffTab && !(isPreviewable && activePreviewMode === 'preview')
  const terminalVoiceEligible = !!attachedSession

  const openEditorCompose = useCallback(() => {
    if (!activeFilePath) return
    voice.open({ surface: 'editor', filePath: activeFilePath, instanceId: activeEditorId })
  }, [voice, activeFilePath, activeEditorId])

  const openTerminalCompose = useCallback(() => {
    if (!attachedSession || !activeTerminalId) return
    voice.open({ surface: 'terminal', owner: chatOwner(attachedSession), instanceId: activeTerminalId })
  }, [voice, attachedSession, activeTerminalId])

  // Every mic starts here. A terminal pane in Chat has a composer of its own, so its take goes
  // there and not through the tray.
  const record = useCallback((ctx: VoiceTargetContext) => {
    const { owner } = ctx
    voice.record(ctx.surface === 'terminal' && owner && inChat(owner.name) ? { surface: 'chat', owner } : ctx)
  }, [voice, inChat])

  const recordEditor = useCallback(() => {
    if (!activeFilePath) return
    record({ surface: 'editor', filePath: activeFilePath, instanceId: activeEditorId })
  }, [record, activeFilePath, activeEditorId])

  const recordTerminal = useCallback(() => {
    if (!attachedSession || !activeTerminalId) return
    record({ surface: 'terminal', owner: chatOwner(attachedSession), instanceId: activeTerminalId })
  }, [record, attachedSession, activeTerminalId])

  // To the FROZEN target of the run, not the active pane: the text must never land in another pane
  // or file.
  const handleVoiceConfirm = useCallback((text: string) => {
    const target = voice.target
    const id = target?.instanceId
    if (!target || !id) return
    if (target.surface === 'editor') {
      if (!editorTargetValid(tree, id, target.filePath, showingTasks)) return
      setEditorInsert({ text, key: newRequestKey(), instanceId: id, filePath: target.filePath })
      showEditor(target.filePath!, id)
    } else {
      const session = target.owner?.name
      if (!session || terminalBindings[id] !== session) return
      if (inChat(session)) dictate(session, text)
      else setTerminalSend({ text, key: newRequestKey(), instanceId: id })
      showTerminal(session)
    }
    voice.confirm(text)
  }, [voice, tree, terminalBindings, showingTasks, inChat, setEditorInsert, setTerminalSend, showTerminal, showEditor])

  // A rename changes the name of the owner in an effect, before the render with the new binding.
  const targetSession = voice.target?.owner?.name
  useEffect(() => {
    if (!voice.target || voice.target.surface === 'chat') return // A chat take has no pane to lose.
    if (voice.state === 'idle') return
    const t = voice.target
    const id = t.instanceId
    if (!id) { voice.markTargetLost(); return }
    if (t.surface === 'editor') {
      if (!editorTargetValid(tree, id, t.filePath, showingTasks)) voice.markTargetLost()
    } else if (!targetSession || terminalBindings[id] !== targetSession) {
      voice.markTargetLost()
    }
  }, [voice, tree, terminalBindings, showingTasks, targetSession])

  return {
    editorVoiceEligible,
    terminalVoiceEligible,
    openEditorCompose,
    openTerminalCompose,
    record,
    recordEditor,
    recordTerminal,
    handleVoiceConfirm,
  }
}
