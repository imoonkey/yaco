/* eslint-disable react-refresh/only-export-components -- the pure target resolver
   ships in this file alongside its sole consumer so it can be unit-tested directly */
import { LoaderCircle, Mic, Square } from 'lucide-react'
import { chatOwner } from '../chat/sessionStore'
import type { CapabilityState, InteractionState, VoiceTargetContext } from '../hooks/useVoice'
import { isFileTab, type GroupTab, type LayoutNode } from '../hooks/workspaceTypes'
import { isPreviewableFile } from '../lib/binaryFiles'
import { KEYS, withKeys } from '../lib/keys'
import { tabByInstance, editorTabView } from '../workspace/panelLayoutModel'

export type VoiceInstanceKind = 'editor' | 'terminal'

export function editorVoiceTab(tree: LayoutNode, instanceId: string): GroupTab | null {
  const t = tabByInstance(tree, instanceId)
  return t && t.kind === 'editor' ? t : null
}

export type VoiceInstance = {
  kind: VoiceInstanceKind
  instanceId: string
  label: string
  filePath?: string
  sessionName?: string
}

export type ResolveVoiceTargetArgs = {
  editorIds: string[]
  terminalIds: string[]
  tree: LayoutNode
  terminalBindings: Record<string, string>
  showingTasks: boolean
  activeEditorId: string
  activeTerminalId: string | null
  recentMultiKind: VoiceInstanceKind
}

const basename = (path: string): string => path.split('/').pop() || path

/** Only where an Editor is mounted: not a diff, not a file in preview, not behind the tasks. */
export function isEditorVoiceEligible(
  tab: GroupTab | null, showingTasks: boolean,
): boolean {
  if (showingTasks) return false
  const tabId = tab && tab.kind === 'editor' ? tab.tabId : null
  if (!isFileTab(tabId)) return false
  if (isPreviewableFile(tabId) && editorTabView(tab).previewMode === 'preview') return false
  return true
}

export function resolveVoiceTarget(args: ResolveVoiceTargetArgs): {
  instances: VoiceInstance[]
  target: VoiceInstance | null
} {
  const { editorIds, terminalIds, tree, terminalBindings, showingTasks } = args

  const instances: VoiceInstance[] = []
  for (const id of editorIds) {
    const tab = editorVoiceTab(tree, id)
    if (!isEditorVoiceEligible(tab, showingTasks)) continue
    const filePath = tab!.kind === 'editor' ? tab!.tabId : ''
    instances.push({ kind: 'editor', instanceId: id, label: basename(filePath), filePath })
  }
  for (const id of terminalIds) {
    const sessionName = terminalBindings[id]
    if (!sessionName) continue
    instances.push({ kind: 'terminal', instanceId: id, label: sessionName, sessionName })
  }

  const find = (kind: VoiceInstanceKind, id: string | null): VoiceInstance | null =>
    (id && instances.find(i => i.kind === kind && i.instanceId === id)) || null

  const activeOf = (kind: VoiceInstanceKind) => kind === 'editor' ? args.activeEditorId : args.activeTerminalId
  const otherKind: VoiceInstanceKind = args.recentMultiKind === 'editor' ? 'terminal' : 'editor'

  const target =
    find(args.recentMultiKind, activeOf(args.recentMultiKind))
    ?? find(otherKind, activeOf(otherKind))
    ?? instances[0]
    ?? null

  return { instances, target }
}

export function instanceFromTarget(target: VoiceTargetContext | null): VoiceInstance | null {
  if (!target?.instanceId) return null
  if (target.surface === 'editor') {
    const filePath = target.filePath ?? ''
    return { kind: 'editor', instanceId: target.instanceId, label: basename(filePath), filePath }
  }
  const sessionName = target.owner?.name ?? ''
  return { kind: 'terminal', instanceId: target.instanceId, label: sessionName, sessionName }
}

export function targetContextOf(inst: VoiceInstance): VoiceTargetContext {
  return inst.kind === 'editor'
    ? { surface: 'editor', filePath: inst.filePath, instanceId: inst.instanceId }
    : { surface: 'terminal', owner: chatOwner(inst.sessionName!), instanceId: inst.instanceId }
}

type Visual = 'ready' | 'recording' | 'processing'

function resolveVisual(state: InteractionState): Visual {
  switch (state) {
    case 'recording': return 'recording'
    case 'requesting_permission':
    case 'transcribing':
      return 'processing'
    default: return 'ready'
  }
}

const MIC_LABEL: Record<Visual, string> = {
  recording: 'Stop recording',
  processing: 'Voice processing',
  ready: 'Start voice recording',
}

type GlobalVoiceControlProps = {
  capability: CapabilityState
  state: InteractionState
  target: VoiceInstance | null
  onRecord: () => void
  onStop: () => void
}

export function GlobalVoiceControl({
  capability, state, target, onRecord, onStop,
}: GlobalVoiceControlProps) {
  const visual = resolveVisual(state)
  const ready = capability.status === 'ready'
  const unavailable = capability.status === 'unavailable' ? capability.message : undefined
  const hasTarget = !!target
  const micDisabled = !ready || (visual === 'ready' && !hasTarget)

  const handleMic = () => {
    if (visual === 'recording') onStop()
    else if (visual === 'ready' && hasTarget) onRecord()
  }

  return (
    <button
      className="chrome-icon-btn flex items-center justify-center cursor-pointer w-7 h-7 rounded disabled:opacity-40 disabled:cursor-default"
      onMouseDown={e => e.preventDefault()} // The focused input keeps the focus.
      onClick={handleMic}
      disabled={micDisabled}
      aria-label={MIC_LABEL[visual]}
      aria-busy={visual === 'processing'}
      title={unavailable ?? withKeys(MIC_LABEL[visual], KEYS.voice)}
      style={visual === 'recording'
        ? { color: 'var(--sol-red)', animation: 'recording-scale 1.2s ease-in-out infinite' }
        : undefined}
    >
      {visual === 'processing'
        ? <LoaderCircle size={15} aria-hidden="true" style={{ animation: 'spinner 0.8s linear infinite' }} />
        : visual === 'recording'
          ? <Square size={12} aria-hidden="true" fill="currentColor" />
          : <Mic size={15} aria-hidden="true" />}
    </button>
  )
}
