import { Suspense, useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { AgentViewToggle } from '../../chat/AgentViewToggle'
import { hasChat, showsChat, useAgentView } from '../../chat/agentView'
import { useChatFiles } from '../../chat/useChatFiles'
import { useChatPeers } from '../../chat/useChatPeers'
import { useReturnToChat } from '../../chat/useMenu'
import { LazyChatView, LazyTerminal } from '../partsAhead'
import { wasSessionLost } from '../../hooks/useApi'
import { continueSessions, openAgain } from '../../lib/continueSessions'
import { VoiceControl } from '../../components/VoiceControl'
import { ProviderIcon } from '../../components/SessionIcons'
import {
  useWorkspaceEnv, useWorkspaceSelection, useWorkspaceLayout,
  useWorkspaceDataContext, useWorkspaceCommands, useWorkspaceVoiceSurface,
  type InsertRequest,
} from '../context'
import { taskAsName } from '../../lib/sessionLook'
import { SessionsOverChat } from '../SessionsOverChat'
import { usePanelInstance } from '../panelInstance'
import { groupOf, tabsInGroup } from '../panelLayoutModel'
import { loadSessionIds } from '../useWorkspaceSessions'
import { PANEL_META } from '../panelMeta'
import type { PanelDefinition } from '../panelRegistry'

function Placeholder({ children }: { children: string }) {
  return (
    <div className="flex items-center justify-center h-full text-ui-md" style={{ color: 'var(--sol-text)' }}>
      {children}
    </div>
  )
}

async function isLost(projectName: string, session: string): Promise<boolean> {
  const id = loadSessionIds(projectName).get(session)
  try {
    return id !== undefined && await wasSessionLost(id)
  } catch (err) {
    // The list closes the pane when the session ended.
    console.warn(`[terminal] cannot tell if ${session} comes back:`, err)
    return true
  }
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
  const instance = usePanelInstance()
  const instanceId = instance?.instanceId ?? 'terminal'
  // A hidden tab keeps its xterm and WebSocket. Nothing mounts at a switch, so the focus must
  // follow explicitly.
  const visible = instance?.visible ?? true

  const parked = instance?.parked
  const bound = parked?.session ?? selection.terminalBindings[instanceId] ?? ''
  const sessionInfo = data.sessions.projectSessions.find(s => s.name === bound) ?? null
  // A session that ends stays in its pane until a second look proves it.
  const [lastSeen, setLastSeen] = useState(sessionInfo)
  /** Another one when a crash took the session and it came back: its terminal attaches again. An agent
   * that starts in an open shell has a new start time too, but another provider and no disconnect. */
  const [life, setLife] = useState(0)
  const [disconnectedLife, setDisconnectedLife] = useState<number | null>(null)
  if (sessionInfo && lastSeen !== sessionInfo) {
    setLastSeen(sessionInfo)
    const isBack = lastSeen?.name === sessionInfo.name && (lastSeen.provider === sessionInfo.provider || disconnectedLife === life)
    if (isBack && lastSeen.createdAt && lastSeen.createdAt !== sessionInfo.createdAt) setLife(life + 1)
  }
  const chatSession = sessionInfo ?? (lastSeen?.name === bound ? lastSeen : null)
  const chatFiles = useChatFiles(bound, chatSession?.sessionPath)
  const chatPeers = useChatPeers()

  const send = voice.terminalSend as (InsertRequest & { instanceId?: string }) | null
  const mySend = !parked && send?.instanceId === instanceId ? send : null

  // Does not pin: a new preview terminal takes the focus by itself and must stay a preview.
  const focusTerminal = () => {
    commands.focusPane('terminal', instanceId)
  }
  const interactTerminal = () => {
    commands.focusPane('terminal', instanceId)
    commands.pinTab(instanceId)
  }

  const showChat = showsChat(agentView, chatSession)
  const shown = `${life} ${bound}`
  const now = useRef({ shown, showChat })
  useEffect(() => { now.current = { shown, showChat } })
  // Not from the state: the answer of `isLost` can come before the next render.
  const isAttached = useRef(false)
  useReturnToChat(bound, bound !== '' && !showChat && visible)
  /** The session that was shown when the list came over it. Another one closes the list. */
  const [listAt, setListAt] = useState<string | null>(null)
  if (listAt !== null && listAt !== bound) setListAt(null)
  const [attached, setAttached] = useState('')
  const terminalOf = !showChat && visible ? bound
    : attached === bound && !(showChat && isMobile) ? attached : ''
  if (terminalOf !== attached) setAttached(terminalOf)

  // Another session can take the name of a parked one, and a click on it would show this terminal.
  const identity = sessionInfo && (sessionInfo.createdAt ?? '')
  const [shownIdentity, setShownIdentity] = useState(identity)
  if (!parked && shownIdentity !== identity) setShownIdentity(identity)
  const endsPark = parked && (showChat || disconnectedLife === life || identity !== shownIdentity) ? parked.end : null
  useEffect(() => endsPark?.(), [endsPark])

  if (!bound) return <Placeholder>Select a session to attach terminal</Placeholder>

  const { focusedPane, activeGroupId } = selection
  const emptyGroupActive = !isMobile && tabsInGroup(panelLayout.desktop, activeGroupId).length === 0
  const groupActive = isMobile || groupOf(panelLayout.desktop, instanceId) === activeGroupId
  const focused = !parked && groupActive && focusedPane.kind === 'terminal' && focusedPane.instanceId === instanceId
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
          {chatSession && <ProviderIcon provider={chatSession.provider} className="w-4 h-4 shrink-0" />}
          <button type="button" aria-haspopup="dialog" title="Other sessions" onClick={() => setListAt(bound)} className="touch-reach min-w-0 flex-1 flex items-center gap-1 font-semibold text-left cursor-pointer">
            <span className="truncate">{data.sessions.renaming.get(bound) ?? (chatSession && taskAsName(chatSession)) ?? bound}</span>
            <ChevronDown size={12} className="shrink-0" aria-hidden="true" />
          </button>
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
      {isMobile && listAt !== null && <SessionsOverChat onClose={() => setListAt(null)} />}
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
                key={life}
                sessionName={bound}
                projectName={projectName}
                provider={sessionInfo?.provider}
                visible={visible && !showChat}
                takesFocus={takesFocus}
                focused={focused}
                startInput={data.sessions.launching.get(bound)}
                onInteract={interactTerminal}
                onFocus={focusTerminal}
                onCloseRequest={() => commands.closePane(instanceId)}
                onAttach={() => { isAttached.current = true; setDisconnectedLife(null) }}
                onDisconnect={() => {
                  isAttached.current = false
                  if (showChat) return setAttached('')
                  setDisconnectedLife(life)
                  if (!parked) void isLost(projectName, bound).then(lost => {
                    if (lost || now.current.shown !== shown || isAttached.current) return
                    if (!now.current.showChat) return commands.closePane(instanceId, true)
                    setAttached('')
                    setDisconnectedLife(null)
                  })
                }}
                sendText={mySend?.text}
                sendTextKey={mySend?.key}
                onOpenCompose={voice.terminal.onOpen}
              />
            </Suspense>
          </div>
        )}
        {showChat && (chatSession ? (
          <Suspense fallback={<Placeholder>Loading session…</Placeholder>}>
            <LazyChatView
              key={bound}
              session={chatSession}
              ended={!sessionInfo}
              isMobile={isMobile}
              visible={visible}
              focused={focused}
              passive={focusedPane.passive}
              voice={voice.chat}
              files={chatFiles}
              onCommand={async (command) => {
                if (command.kind === 'rename') return data.sessions.renameSession(chatSession, command.name)
                commands.showHistory()
                return true
              }}
              peers={chatPeers}
              onContinue={() => (!sessionInfo ? openAgain(chatSession)
                : chatSession.status === 'crashed' ? data.sessions.continueSession(chatSession, chatSession.provider)
                  : continueSessions([bound]))}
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
