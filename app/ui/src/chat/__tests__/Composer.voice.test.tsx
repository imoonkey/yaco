// @vitest-environment jsdom
//
// Dictation in the composer: where the text goes, and what the controls show.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_WORKSPACE_VOICE } from '../../workspace/context'
import { Composer } from '../Composer'
import { dictate } from '../dictation'
import { getChatSession, renameChatSessions, updateChatSession, useChatSession } from '../sessionStore'
import type { ChatVoice } from '../VoiceTake'

vi.mock('../../hooks/useApi', () => ({ fetchComposerCatalog: () => new Promise(() => {}), fetchSessionFiles: () => new Promise(() => {}) }))

const VOICE: ChatVoice = { ...DEFAULT_WORKSPACE_VOICE.chat, available: true }
let handle = ''
let n = 0

function Harness({ voice, focused, passive, working }: { voice: ChatVoice; focused: boolean; passive?: boolean; working: boolean }) {
  const { draft, images, uploading } = useChatSession(handle)
  return (
    <Composer
      handle={handle} voice={voice} draft={draft} images={images} uploading={uploading}
      onDraftChange={text => updateChatSession(handle, () => ({ draft: text }))}
      items={[]} onSend={() => {}} onTab={null} onStop={working ? () => {} : null} stopDisabled={false} disabled={false} sending={false}
      placeholder="" status="Working…" enterSends focused={focused} passive={passive}
    />
  )
}
const mount = (voice: Partial<ChatVoice> = {}, { focused = false, working = false } = {}) =>
  render(<Harness voice={{ ...VOICE, ...voice }} focused={focused} working={working} />)
const input = () => screen.getByRole<HTMLTextAreaElement>('textbox')
const say = (text: string) => act(() => dictate(handle, text))
const type = (text: string) => fireEvent.change(input(), { target: { value: text } })
function caret(at: number) {
  input().focus()
  input().setSelectionRange(at, at)
  fireEvent.keyUp(input())
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  handle = `s-${n++}`
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('dictated text', () => {
  it('goes in at the caret, and the caret follows it', () => {
    mount()
    type('fix now')
    caret(3)
    say('the parser')
    expect(input().value).toBe('fix the parser now')
    expect(input().selectionStart).toBe(14)
    say('today')
    expect(input().value).toBe('fix the parser today now')
  })
  it('ends a selection that it replaces with the same words', () => {
    mount()
    type('the cat sat')
    caret(4)
    input().setSelectionRange(4, 7)
    fireEvent.keyUp(input())
    say('cat')
    expect(input().value).toBe('the cat sat')
    expect([input().selectionStart, input().selectionEnd]).toEqual([7, 7])
  })
  it('goes to the caret of a composer that is not on screen', () => {
    const { unmount } = mount()
    type('fix now')
    caret(3)
    unmount()
    say('it')
    expect(getChatSession(handle).draft).toBe('fix it now')
  })
  it('goes to the end of a stored draft that got the focus by itself', () => {
    updateChatSession(handle, () => ({ draft: 'look at' }))
    mount({}, { focused: true })
    expect(document.activeElement).toBe(input())
    say('this')
    expect(input().value).toBe('look at this')
  })
  it('does not take the focus: that would open a phone keyboard', () => {
    mount()
    const select = vi.spyOn(input(), 'setSelectionRange')
    say('hello')
    expect(input().value).toBe('hello')
    expect(select).not.toHaveBeenCalled()
  })
  it('waits until an IME has its text', () => {
    mount()
    fireEvent.compositionStart(input())
    type('ni')
    say('hello')
    expect(input().value).toBe('ni')
    type('你')
    fireEvent.compositionEnd(input())
    expect(input().value).toBe('你 hello')
  })
  it('is not lost when the composer goes away in a composition', () => {
    const { unmount } = mount()
    fireEvent.compositionStart(input())
    say('hello')
    unmount()
    expect(getChatSession(handle).draft).toBe('hello')
  })
  it.each([false, true])('goes to the caret of a session that was renamed, also when it waited for an IME (%s)', (composing) => {
    const { unmount } = mount()
    type('fix now')
    caret(3)
    if (composing) {
      fireEvent.compositionStart(input())
      say('it')
    }
    const from = handle
    handle = `${from}-new`
    act(() => renameChatSessions(new Map([[from, handle]]), new Map([[from, handle]])))
    unmount()
    if (!composing) say('it')
    expect(getChatSession(handle).draft).toBe('fix it now')
    expect(getChatSession(from).draft).toBe('')
  })
  it('goes to the end when a rename put another draft before the text of the caret', () => {
    const to = `${handle}-new`
    updateChatSession(to, () => ({ draft: 'leftover words' }))
    const { unmount } = mount()
    type('fix now')
    caret(3)
    act(() => renameChatSessions(new Map([[handle, to]]), new Map([[handle, to]])))
    unmount()
    act(() => dictate(to, 'it'))
    expect(getChatSession(to).draft).toBe('leftover words\nfix now it')
  })
})

describe('controls', () => {
  it('has no mic without voice', () => {
    mount({ available: false })
    expect(screen.queryByRole('button', { name: 'Dictate' })).toBeNull()
  })
  it('records for its session, and a tap leaves the focus alone', () => {
    const onRecord = vi.fn()
    mount({ onRecord })
    const mic = screen.getByRole('button', { name: 'Dictate' })
    expect(fireEvent.mouseDown(mic)).toBe(false)
    fireEvent.click(mic)
    expect(onRecord).toHaveBeenCalledWith(handle)
  })
  it('shows the time, Finish and Cancel next to the Stop of the agent', () => {
    const onStop = vi.fn()
    const onDiscard = vi.fn()
    mount({ state: 'recording', session: handle, elapsedMs: 65_000, onStop, onDiscard }, { working: true })
    expect(screen.getByRole('timer').textContent).toBe('1:05')
    expect(screen.getByRole('status').textContent).toBe('Recording')
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Finish recording' }))
    expect(onStop).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel recording' }))
    expect(onDiscard).toHaveBeenCalledTimes(1)
    expect(input().disabled).toBe(false)
  })
  it('names the session of a take that is not its own', () => {
    mount({ state: 'transcribing', session: 'other' })
    expect(screen.getByRole('status').textContent).toBe('Transcribing… for other')
  })
  it('offers Retry only when there is audio', () => {
    const onRetry = vi.fn()
    const { unmount } = mount({ failure: { session: handle, message: 'Failed.', retryable: true }, onRetry })
    expect(screen.getByRole('alert').textContent).toContain('Failed.')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    unmount()
    mount({ failure: { session: 'other', message: 'No speech detected.', retryable: false } })
    expect(screen.getByRole('alert').textContent).toContain('other: No speech detected.')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })
})

it.each([true, false])('a pane that comes to the front takes the focus from an input, unless passive (%s)', (passive) => {
  const field = document.body.appendChild(document.createElement('input'))
  const view = render(<Harness voice={VOICE} focused={false} working={false} />)
  field.focus()
  view.rerender(<Harness voice={VOICE} focused passive={passive} working={false} />)
  expect(document.activeElement === field).toBe(passive)
  field.remove()
})
