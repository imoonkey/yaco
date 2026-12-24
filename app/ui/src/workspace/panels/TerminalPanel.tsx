import { lazy, Suspense, useState } from 'react'
import { AgentViewToggle } from '../../chat/AgentViewToggle'
import { hasChat, showsChat, useAgentView } from '../../chat/agentView'
import { useChatFiles } from '../../chat/useChatFiles'
import { LazyChatView } from '../partsAhead'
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

const LazyTerminal = lazy(() =>
  import('../../components/Terminal').then(m => ({ default: m.Terminal })),
)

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
  // Without a PanelHost, as in a test, it is 'terminal'.
  const instance = usePanelInstance()
  const instanceId = instance?.instanceId ?? 'terminal'
  // A hidden tab keeps its xterm and WebSocket. Nothing mounts at a switch, so the focus must
  // follow explicitly.
  const visible = instance?.visible ?? true

  const bound = selection.terminalBindings[instanceId] ?? ''
  const sessionInfo = data.sessions.projectSessions.find(s => s.name === bound) ?? null
  const chatFiles = useChatFiles(bound, sessionInfo?.sessionPath)

  const send = voice.terminalSend as (InsertRequest & { instanceId?: string }) | null
  const mySend = send?.instanceId === instanceId ? send : null

  // Does not pin: a new preview terminal takes the focus by itself and must stay a preview.
  const focusTerminal = () => {
    commands.focusPane('terminal', instanceId)
  }
  // A click or a key in a preview terminal makes its tab permanent.
  const interactTerminal = () => {
    commands.focusPane('terminal', instanceId)
    commands.pinTab(instanceId)
  }

  const showChat = showsChat(agentView, sessionInfo)
  // The session whose terminal is mounted here: from when it is first on screen, until the pane
  // gets another session, or is a phone that shows the chat.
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
  // A pane also becomes visible with no act of the user (`passive`): the page loads, or the tab
  // before it closes when its session ends.
  const takesFocus = emptyGroupActive || otherPaneFocused ? false
    : focused && !focusedPane.passive ? true : 'unless-typing'

  return (
    <>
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

// eslint-disable-next-line react-refresh/only-export-components
export const terminalPanelDef: PanelDefinition = {
  ...PANEL_META.terminal,
  Component: TerminalPanel,
}
