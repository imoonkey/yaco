/* eslint-disable react-refresh/only-export-components -- the pure target resolver
   ships in this file alongside its sole consumer so it can be unit-tested directly */
import type { ComponentProps } from 'react'
import { chatOwner } from '../chat/sessionStore'
import type { VoiceTargetContext } from '../hooks/useVoice'
import { isFileTab, type GroupTab, type LayoutNode } from '../hooks/workspaceTypes'
import { isPreviewableFile } from '../lib/binaryFiles'
import { VoiceButton, type VoiceControl } from './VoiceControl'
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

const STYLES = { recording: { color: 'var(--sol-red)', animation: 'recording-scale 1.2s ease-in-out infinite' } }

export function GlobalVoiceControl({ target, ...voice }: ComponentProps<typeof VoiceControl> & { target: VoiceInstance | null }) {
  return (
    <VoiceButton
      {...voice}
      canRecord={target !== null}
      disabled={voice.capability.status !== 'ready'}
      size={15}
      className="chrome-icon-btn flex items-center justify-center cursor-pointer w-7 h-7 rounded disabled:opacity-40 disabled:cursor-default"
      styles={STYLES}
    />
  )
}
