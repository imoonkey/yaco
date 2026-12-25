import { useCallback, useEffect } from 'react'
import { dictate } from '../chat/dictation'
import { chatOwner } from '../chat/sessionStore'
import type { UseVoiceReturn, VoiceTargetContext } from '../hooks/useVoice'
import type { LayoutNode, PreviewMode } from '../hooks/workspaceTypes'
import type { FocusTarget, InsertRequest } from './context'
import { isEditorVoiceEligible, editorVoiceTab } from '../components/GlobalVoiceControl'

/** A confirmed transcript routed to one editor/terminal instance. `instanceId`
 *  rides the existing `editorInsert`/`terminalSend` key-bump channel so only the
 *  matching pane consumes it; the editor insert also carries `filePath` so the
 *  pane can reject a take whose file is no longer active (design: §B/§E — same
 *  treatment as `jumpRequest`). Terminal sends stay `{ text, key, instanceId }`. */
export type VoiceInsert = InsertRequest & { instanceId: string; filePath?: string }

interface UseWorkspaceVoiceOpts {
  voice: UseVoiceReturn
  // The active editor/terminal instance — the mobile per-pane mic and the F5
  // quick-record path dictate into whichever instance is active.
  activeEditorId: string
  activeTerminalId: string | null
  // Active-editor/terminal surface state, for the (active-pane) eligibility the
  // mobile mic + keyboard read.
  activeFilePath: string | null
  attachedSession: string | null
  activeDiffTab: boolean
  isPreviewable: boolean
  // The active-group editor tab's per-tab preview mode — paired with `isPreviewable`
  // above so the active-editor voice gate reads ONE tab (resolved by the caller).
  activePreviewMode: PreviewMode
  // The home editor is hidden behind the tasks panel — its take is lost.
  showingTasks: boolean
  // The group tree, for instanceId-checked confirm + target-loss: the frozen run
  // target must still be presented, editably, by the exact tab it was bound to.
  tree: LayoutNode
  terminalBindings: Record<string, string>
  /** The pane of this session shows Chat, not a terminal. */
  inChat: (sessionName: string) => boolean
  setEditorInsert: (v: VoiceInsert | null) => void
  setTerminalSend: (v: VoiceInsert | null) => void
  focusPane: (kind: FocusTarget, instanceId: string) => void
}

/** Is editor instance `id` still presenting `filePath` in an *editable* Editor?
 *  Reuses the shared eligibility predicate (no diff, no preview render, not hidden
 *  by tasks — the preview mode read from the tab's own view) so a take never lands
 *  where no Editor is mounted, then pins the active tab to the exact target file. */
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
    setEditorInsert, setTerminalSend, focusPane,
  } = opts

  // The active editor's OWN view mode gates its eligibility (per-tab): a previewable
  // file rendered in `preview` shows no editable Editor to dictate into.
  const editorVoiceEligible = !!activeFilePath && !activeDiffTab && !(isPreviewable && activePreviewMode === 'preview')
  const terminalVoiceEligible = !!attachedSession

  // Open the compose tray (idle: type / paste, with the in-tray Record button),
  // bound to the active instance.
  const openEditorCompose = useCallback(() => {
    if (!activeFilePath) return
    voice.open({ surface: 'editor', filePath: activeFilePath, instanceId: activeEditorId })
  }, [voice, activeFilePath, activeEditorId])

  const openTerminalCompose = useCallback(() => {
    if (!attachedSession || !activeTerminalId) return
    voice.open({ surface: 'terminal', owner: chatOwner(attachedSession), instanceId: activeTerminalId })
  }, [voice, attachedSession, activeTerminalId])

  // Every mic starts here. A terminal pane in Chat has a composer of its own, so its
  // take goes there and not through the tray.
  const record = useCallback((ctx: VoiceTargetContext) => {
    const { owner } = ctx
    voice.record(ctx.surface === 'terminal' && owner && inChat(owner.name) ? { surface: 'chat', owner } : ctx)
  }, [voice, inChat])

  // Start a take directly into the active instance (the F5 / Ctrl+Shift+V quick-
  // record path from idle, and the mobile per-pane mic).
  const recordEditor = useCallback(() => {
    if (!activeFilePath) return
    record({ surface: 'editor', filePath: activeFilePath, instanceId: activeEditorId })
  }, [record, activeFilePath, activeEditorId])

  const recordTerminal = useCallback(() => {
    if (!attachedSession || !activeTerminalId) return
    record({ surface: 'terminal', owner: chatOwner(attachedSession), instanceId: activeTerminalId })
  }, [record, attachedSession, activeTerminalId])

  // Route Insert by the run's FROZEN target instance, not the active pane, and
  // only when that pane still presents the target file editably — text captured
  // for one editor/terminal can never land in another pane or a different file.
  const handleVoiceConfirm = useCallback((text: string) => {
    const target = voice.target
    const id = target?.instanceId
    if (!target || !id) return
    if (target.surface === 'editor') {
      if (!editorTargetValid(tree, id, target.filePath, showingTasks)) return
      setEditorInsert({ text, key: Date.now(), instanceId: id, filePath: target.filePath })
    } else {
      const session = target.owner?.name
      if (!session || terminalBindings[id] !== session) return
      if (inChat(session)) dictate(session, text)
      else setTerminalSend({ text, key: Date.now(), instanceId: id })
      focusPane('terminal', id)
    }
    voice.confirm(text)
  }, [voice, tree, terminalBindings, showingTasks, inChat, setEditorInsert, setTerminalSend, focusPane])

  // Detect target loss while the tray is open: the bound instance stopped
  // presenting the target file editably / stopped being bound to the target session.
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
