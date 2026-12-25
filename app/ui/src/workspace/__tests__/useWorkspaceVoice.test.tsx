// @vitest-environment jsdom
//
// Which draft a mic and the Insert of the tray write to, by the view of the pane.
import { useEffect } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatOwner, getChatSession, renameChatSessions, updateChatSession } from '../../chat/sessionStore'
import type { UseVoiceReturn, VoiceTargetContext } from '../../hooks/useVoice'
import { useWorkspaceVoice } from '../useWorkspaceVoice'

const TERMINAL: VoiceTargetContext = { surface: 'terminal', owner: chatOwner('a-1'), instanceId: 'terminal' }
const CHAT: VoiceTargetContext = { surface: 'chat', owner: chatOwner('a-1') }
const voice = { record: vi.fn(), confirm: vi.fn(), markTargetLost: vi.fn(), state: 'idle', target: null as VoiceTargetContext | null }
const setTerminalSend = vi.fn()
const showTerminal = vi.fn()
const showEditor = vi.fn()

const TREE = { kind: 'tabs', id: 'g', activeTab: 'terminal', tabs: [{ kind: 'terminal', instanceId: 'terminal' }, { kind: 'editor', instanceId: 'editor', tabId: 'a.ts' }] } as never

function mount(chat: boolean, target: VoiceTargetContext | null = null, bound = 'a-1', effect = () => {}) {
  return renderHook(() => { useEffect(effect); return useWorkspaceVoice({
    voice: { ...voice, target, state: target ? 'composing' : 'idle' } as unknown as UseVoiceReturn,
    activeEditorId: 'editor', activeTerminalId: 'terminal', activeFilePath: 'a.ts', attachedSession: 'a-1',
    activeDiffTab: false, isPreviewable: false, activePreviewMode: 'edit', showingTasks: false,
    tree: TREE,
    terminalBindings: { terminal: bound }, inChat: () => chat,
    setEditorInsert: vi.fn(), setTerminalSend, showTerminal, showEditor,
  }) }).result.current
}

beforeEach(() => { vi.clearAllMocks(); updateChatSession('a-1', () => ({ draft: '' })) })
afterEach(cleanup)

describe('useWorkspaceVoice', () => {
  it('F5 and the header mic record for the composer when the pane is in Chat', () => {
    mount(true).recordTerminal()
    expect(voice.record).toHaveBeenLastCalledWith(CHAT)
    mount(false).recordTerminal()
    expect(voice.record).toHaveBeenLastCalledWith(TERMINAL)
  })
  it('the global mic does the same, and leaves an editor target alone', () => {
    mount(true).record(TERMINAL)
    expect(voice.record).toHaveBeenLastCalledWith(CHAT)
    const editor: VoiceTargetContext = { surface: 'editor', filePath: 'a.ts', instanceId: 'editor' }
    mount(true).record(editor)
    expect(voice.record).toHaveBeenLastCalledWith(editor)
  })
  it('Insert of the tray writes to the draft of a pane in Chat', () => {
    const inChat = mount(true, TERMINAL)
    act(() => inChat.handleVoiceConfirm('hello'))
    expect(getChatSession('a-1').draft).toBe('hello')
    expect(setTerminalSend).not.toHaveBeenCalled()
    const inTerminal = mount(false, TERMINAL)
    act(() => inTerminal.handleVoiceConfirm('hello'))
    expect(setTerminalSend).toHaveBeenCalledWith(expect.objectContaining({ text: 'hello', instanceId: 'terminal' }))
  })
  it('Insert of the tray brings the tab of its target to the front', () => {
    const terminal = mount(false, TERMINAL)
    act(() => terminal.handleVoiceConfirm('hello'))
    expect(showTerminal).toHaveBeenCalledWith('a-1')
    const editor = mount(false, { surface: 'editor', filePath: 'a.ts', instanceId: 'editor' })
    act(() => editor.handleVoiceConfirm('hello'))
    expect(showEditor).toHaveBeenCalledWith('a.ts', 'editor')
    expect(voice.confirm).toHaveBeenCalledTimes(2)
  })
  it('a chat take is not lost when its pane shows another session; a terminal take is', () => {
    mount(true, CHAT, 'b-2')
    expect(voice.markTargetLost).not.toHaveBeenCalled()
    mount(false, TERMINAL, 'b-2')
    expect(voice.markTargetLost).toHaveBeenCalled()
  })
  it('a terminal take is not lost while the pane still has the old name', () => {
    const target: VoiceTargetContext = { surface: 'terminal', owner: chatOwner('c-1'), instanceId: 'terminal' }
    // The page renames in an effect: the new binding comes with the next render.
    mount(false, target, 'c-1', () => renameChatSessions(new Map([['c-1', 'c-2']]), new Map()))
    expect(voice.markTargetLost).not.toHaveBeenCalled()
  })
  it('a terminal take follows a rename of its session', () => {
    mount(false).recordTerminal()
    const target = voice.record.mock.lastCall![0] as VoiceTargetContext
    renameChatSessions(new Map([['a-1', 'b-2']]), new Map())
    const renamed = mount(false, target, 'b-2')
    expect(voice.markTargetLost).not.toHaveBeenCalled()
    act(() => renamed.handleVoiceConfirm('hello'))
    expect(setTerminalSend).toHaveBeenCalledWith(expect.objectContaining({ text: 'hello', instanceId: 'terminal' }))
    mount(false, target, 'a-1')
    expect(voice.markTargetLost).toHaveBeenCalled()
  })
})
