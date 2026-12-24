// TerminalPanel — one terminal pane's BODY, instance-aware (design: VSCode Tab
// Groups / vt-bodies). The workspace holds N terminal tabs across its groups; this
// component renders ONE of them and reads its identity from `usePanelInstance()`.
//
// Its binding is per-instance: `bound = terminalBindings[instanceId] ?? ''`.
// Unbound → the "Select a session to attach" idle placeholder (the ONLY idle
// state); bound → a lazy `Terminal` (xterm). Chrome is UNFRAMED and the body owns
// NO tab header: the GROUP tab bar renders this terminal's tab + its close ×
// (close/split live there), so an unbound pane is never an unclosable orphan.
//
// Structural ops route by instance id, never by session lifecycle:
//   - terminal close / disconnect → `closePane(instanceId)` — the pane's tab
//     detaches; the underlying session KEEPS RUNNING (no kill).
//   - mousedown / terminal interaction → `focusPane('terminal', instanceId)`.
//
// An agent session has two views of one tmux session: `Terminal` (xterm) and
// `ChatView` (its provider log). On DESKTOP a terminal that was shown stays mounted
// behind the chat, as a hidden tab does, so the way back is no new tmux attach. On
// MOBILE it goes: a phone in Chat holds no tmux client.
//
// Voice is the SINGLE screen-level surface (one `useVoice` + one `ComposeTray`),
// not a panel-private machine. In Chat every mic dictates into the draft of the
// composer, without the tray. On DESKTOP the global voice control owns the mic, so
// the body renders no chrome at all; on MOBILE there is no group tab bar, so the
// single active pane keeps a slim header (provider icon + session name + the
// per-pane mic). The screen-routed `terminalSend` carries the target instanceId
// frozen at record start; this pane consumes it IFF that id matches — the same
// per-instance gate as `jumpRequest`.
import { lazy, Suspense, useState } from 'react'
import { AgentViewToggle } from '../../chat/AgentViewToggle'
import { hasChat, showsChat, useAgentView } from '../../chat/agentView'
import { useChatFiles } from '../../chat/useChatFiles'
import { VoiceControl } from '../../components/VoiceControl'
import { ProviderIcon } from '../../components/SessionIcons'
import {
  useWorkspaceEnv, useWorkspaceSelection, useWorkspaceLayout,
  useWorkspaceDataContext, useWorkspaceCommands, useWorkspaceVoiceSurface,
  type InsertRequest,
} from '../context'
import { usePanelInstance } from '../panelInstance'
import { groupOf, tabsInGroup } from '../panelLayoutModel'
import { PANEL_META } from '../panelMeta'
import type { PanelDefinition } from '../panelRegistry'

// Terminal pulls xterm (~250KB); keep it off the critical path like the inline
// body did.
const LazyTerminal = lazy(() =>
  import('../../components/Terminal').then(m => ({ default: m.Terminal })),
)

const LazyChatView = lazy(() => import('../../chat/ChatView').then(m => ({ default: m.ChatView })))

function Placeholder({ children }: { children: string }) {
  return (
    <div className="flex items-center justify-center h-full text-ui-md" style={{ color: 'var(--sol-text)' }}>
      {children}
    </div>
  )
}

export function TerminalPanel() {
  const env = useWorkspaceEnv()
  const selection = useWorkspaceSelection()
  const { panelLayout } = useWorkspaceLayout()
  const data = useWorkspaceDataContext()
  const commands = useWorkspaceCommands()
  const voice = useWorkspaceVoiceSurface()

  const { name: projectName } = env.project
  const { isMobile } = env.viewport
  const agentView = useAgentView()
  // Singleton/home terminal id outside a PanelHost (isolation tests) is 'terminal'.
  const instance = usePanelInstance()
  const instanceId = instance?.instanceId ?? 'terminal'
  // False while this pane is a group's kept-but-hidden tab: the xterm and its
  // WebSocket stay live, so the switch back is a visibility flip instead of a fresh
  // tmux attach — but keyboard focus has to follow the switch explicitly, since
  // nothing remounts.
  const visible = instance?.visible ?? true

  const bound = selection.terminalBindings[instanceId] ?? ''
  const sessionInfo = data.sessions.projectSessions.find(s => s.name === bound) ?? null
  const chatFiles = useChatFiles(bound, sessionInfo?.sessionPath)

  // The screen routes `terminalSend` with the target instanceId frozen at record
  // start. Consume it IFF it targets THIS pane — read structurally, like
  // `jumpRequest`, until the surface type carries the field.
  const send = voice.terminalSend as (InsertRequest & { instanceId?: string }) | null
  const mySend = send?.instanceId === instanceId ? send : null

  // Focus tracking only (programmatic auto-focus included): mark this the focused
  // terminal WITHOUT pinning, so a freshly-created PREVIEW terminal survives its
  // own mount/auto-focus and stays a preview until a genuine interaction.
  const focusTerminal = () => {
    commands.focusPane('terminal', instanceId)
  }
  // A genuine user interaction (real click / keystroke / paste in the xterm) focuses
  // AND pins the tab (clears preview) — mirroring the editor's promote-on-edit, so a
  // previewed terminal you actually use becomes permanent (click once = preview,
  // click again / interact = pinned) instead of being replaced by the next preview.
  const interactTerminal = () => {
    commands.focusPane('terminal', instanceId)
    commands.pinTab(instanceId)
  }

  const showChat = showsChat(agentView, sessionInfo)
  // The session whose terminal is mounted here: from when it is first on screen, until
  // the pane gets another session, or is a phone that shows the chat.
  const [attached, setAttached] = useState('')
  const terminalOf = !showChat && visible ? bound
    : attached === bound && !(showChat && isMobile) ? attached : ''
  if (terminalOf !== attached) setAttached(terminalOf)

  if (!bound) return <Placeholder>Select a session to attach terminal</Placeholder>

  const { focusedPane, activeGroupId } = selection
  // The user can choose an empty group while this pane still mounts, as after a split.
  const emptyGroupActive = !isMobile && tabsInGroup(panelLayout.desktop, activeGroupId).length === 0
  // The active group can change without the focused pane, as after a click on a tab bar.
  const groupActive = isMobile || groupOf(panelLayout.desktop, instanceId) === activeGroupId
  const focused = groupActive && focusedPane.kind === 'terminal' && focusedPane.instanceId === instanceId
  // On a phone the editor is not on screen together with this pane.
  const otherPaneFocused = !focused && (isMobile
    ? focusedPane.kind === 'terminal'
    : groupOf(panelLayout.desktop, focusedPane.instanceId) !== null)
  // A pane also becomes visible with no act of the user (`passive`): the page loads, or
  // the tab before it closes when its session ends.
  const takesFocus = emptyGroupActive || otherPaneFocused ? false
    : focused && !focusedPane.passive ? true : 'unless-typing'

  return (
    <>
      {/* Mobile-only header: no group tab bar exists on mobile, so the single
          active pane carries its session identity + the per-pane mic. On desktop
          the group tab bar owns the tab (name + close), so the body has no chrome. */}
      {isMobile && (
        <div className="h-7 flex items-center gap-2 px-2 text-ui-md shrink-0" style={{ backgroundColor: 'var(--sol-header-bg)', borderBottom: '1px solid var(--sol-border)', color: 'var(--sol-text-brown)' }}>
          {sessionInfo && <ProviderIcon provider={sessionInfo.provider} className="w-4 h-4 shrink-0" />}
          <span className="truncate flex-1 font-semibold">{bound}</span>
          {hasChat(sessionInfo?.provider) && <AgentViewToggle />}
          {(!showChat || voice.chat.available) && (
            <VoiceControl
              capability={voice.terminal.capability}
              state={voice.terminal.state}
              onRecord={voice.terminal.onRecord}
              onStop={voice.terminal.onStop}
            />
          )}
        </div>
      )}
      <div
        className="relative flex-1 min-h-0 overflow-hidden select-text"
        style={{ userSelect: 'text', WebkitUserSelect: 'text', backgroundColor: 'var(--sol-editor-bg)' }}
        onMouseDown={interactTerminal}
        onFocusCapture={showChat ? focusTerminal : undefined}
      >
        {terminalOf && (
          // Hidden as `PanelGroup` hides a tab: laid out at full size, but `inert`.
          <div inert={showChat} className={`absolute inset-0 p-[3px] ${showChat ? 'invisible' : ''}`}>
            <Suspense fallback={<Placeholder>Connecting terminal…</Placeholder>}>
              <LazyTerminal
                sessionName={bound}
                projectName={projectName}
                provider={sessionInfo?.provider}
                visible={visible && !showChat}
                takesFocus={takesFocus}
                focused={focused}
                onInteract={interactTerminal}
                onFocus={focusTerminal}
                onCloseRequest={() => commands.closePane(instanceId)}
                // Behind a chat only the terminal goes: the chat says what happened.
                onDisconnect={() => (showChat ? setAttached('') : commands.closePane(instanceId, true))}
                sendText={mySend?.text}
                sendTextKey={mySend?.key}
                onOpenCompose={voice.terminal.onOpen}
              />
            </Suspense>
          </div>
        )}
        {showChat && (sessionInfo ? (
          <Suspense fallback={<Placeholder>Loading session…</Placeholder>}>
            <LazyChatView
              key={bound}
              session={sessionInfo}
              isMobile={isMobile}
              visible={visible}
              focused={focused}
              passive={focusedPane.passive}
              voice={voice.chat}
              files={chatFiles}
            />
          </Suspense>
        ) : <Placeholder>Loading session…</Placeholder>)}
      </div>
    </>
  )
}

// The panel registers itself by exporting its definition alongside the
// component; the registry assembles these in a later integration phase.
// eslint-disable-next-line react-refresh/only-export-components
export const terminalPanelDef: PanelDefinition = {
  ...PANEL_META.terminal,
  Component: TerminalPanel,
}
