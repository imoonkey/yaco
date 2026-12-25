// @vitest-environment jsdom
//
// The keys of the composer: the pickers, the prompt history, and what still sends.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_WORKSPACE_VOICE } from '../../workspace/context'
import { Composer } from '../Composer'
import { getChatSession, updateChatSession, useChatSession } from '../sessionStore'
import type { ChatItem } from '../transcript'

const api = vi.hoisted(() => ({ fetchComposerCatalog: vi.fn(), fetchSessionFiles: vi.fn() }))
vi.mock('../../hooks/useApi', () => api)

const prompt = (offset: number, text: string, kind = 'user') => ({ key: `${offset}:0`, ts: null, kind, text }) as ChatItem
const onSend = vi.fn()
const onTab = vi.fn()
const onStop = vi.fn()
let handle = ''
let n = 0

function Harness({ items = [], disabled = false, works = false, stopDisabled = false }: { items?: ChatItem[]; disabled?: boolean; works?: boolean; stopDisabled?: boolean }) {
  const { draft, images, uploading } = useChatSession(handle)
  return (
    <Composer
      handle={handle} voice={DEFAULT_WORKSPACE_VOICE.chat} draft={draft} images={images} uploading={uploading} items={items}
      onDraftChange={text => updateChatSession(handle, () => ({ draft: text }))}
      onSend={onSend} onTab={onTab} onStop={works ? onStop : null} stopDisabled={stopDisabled} disabled={disabled} sending={false}
      placeholder="" status="" enterSends focused
    />
  )
}
const input = () => screen.getByRole<HTMLTextAreaElement>('textbox')
const options = () => screen.queryAllByRole('option').map(o => o.querySelector('.chat-picker-name')!.textContent)
const active = () => screen.queryByRole('option', { selected: true })?.querySelector('.chat-picker-name')!.textContent
const type = (value: string) => act(async () => { fireEvent.change(input(), { target: { value } }) })
/** True when the browser may do its own thing too. */
const key = (name: string, fields: object = {}) => fireEvent.keyDown(input(), { key: name, ...fields })
async function mount(props: Parameters<typeof Harness>[0] = {}) {
  const utils = render(<Harness {...props} />)
  await act(async () => {})
  return { ...utils, update: (next: typeof props) => utils.rerender(<Harness {...next} />) }
}

/** An element has another width. */
let resize: (element: Element) => void

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observed: Element | null = null
    constructor(callback: () => void) { resize = (element) => { if (element === this.observed) callback() } }
    observe(element: Element) { this.observed = element }
    disconnect() {}
  })
  handle = `k-${n++}`
  Element.prototype.scrollIntoView = () => {}
  onSend.mockReset()
  onTab.mockReset()
  onStop.mockReset()
  api.fetchComposerCatalog.mockReset().mockResolvedValue({
    skillPrefix: '$', filePrefix: '',
    commands: [{ name: 'compact', description: 'Summarize' }],
    skills: [{ name: 'code-review', description: 'Review' }, { name: 'tdd', description: 'Tests' }],
    builtins: ['compact', 'review'],
  })
  api.fetchSessionFiles.mockReset().mockResolvedValue([{ name: 'a.ts', path: 'src/a.ts', type: 'file' }])
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('the input gets the height of its text again when its width changes', async () => {
  await mount()
  Object.defineProperty(input(), 'scrollHeight', { value: 90 })
  resize(screen.getByRole('button', { name: 'Send' }).parentElement!)
  expect(input().style.height).toBe('90px')
})

describe('an open list', () => {
  it('moves with the arrows, round the ends, and starts at the best match again', async () => {
    await mount()
    await type('/')
    expect(options()).toEqual(['compact', 'code-review', 'tdd'])
    expect(active()).toBe('compact')
    expect(key('ArrowUp')).toBe(false)
    expect(active()).toBe('tdd')
    key('ArrowDown')
    key('ArrowDown')
    expect(active()).toBe('code-review')
    await type('/c')
    expect(active()).toBe(options()[0])
    key('ArrowDown')
    await type('')
    await type('/c')
    expect(active()).toBe(options()[0])
  })

  it.each(['Enter', 'Tab'])('%s chooses and sends nothing; the next Enter sends', async (name) => {
    await mount()
    await type('/rev')
    expect(key(name)).toBe(false)
    expect(input().value).toBe('$code-review ')
    expect(input().selectionStart).toBe(13)
    expect(options()).toEqual([])
    expect(onSend).not.toHaveBeenCalled()
    expect(onTab).not.toHaveBeenCalled()
    key('Enter')
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it.each(['/compact', '$tdd', '/review', '/usage'])('Enter sends the complete word %s as it is', async (text) => {
    await mount()
    await type(text)
    key('Enter')
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(input().value).toBe(text)
  })

  it('Escape closes it for this word, and Enter then sends', async () => {
    await mount()
    await type('/c')
    key('Escape')
    expect(options()).toEqual([])
    await type('/co')
    expect(options()).toEqual([])
    key('Enter')
    expect(onSend).toHaveBeenCalledTimes(1)
    act(() => updateChatSession(handle, () => ({ draft: '' })))
    await type('/')
    expect(options()).not.toEqual([])
    key('Escape')
    await type('@a')
    expect(options()).toEqual(['a.ts'])
    await type('/rev')
    key('Escape')
    await type('/com')
    expect(options()).toEqual(['compact'])
  })

  it.each(['ctrlKey', 'metaKey'])('Enter with %s sends nothing either', async (modifier) => {
    await mount()
    await type('/com')
    key('Enter', { [modifier]: true })
    expect(onSend).not.toHaveBeenCalled()
    expect(input().value).toBe('/compact ')
  })

  it.each([{ isComposing: true }, { keyCode: 229 }])('an IME key %j neither chooses nor sends', async (ime) => {
    await mount()
    await type('/c')
    for (const name of ['Enter', 'Tab', 'ArrowDown', 'Escape']) expect(key(name, ime)).toBe(true)
    expect(input().value).toBe('/c')
    expect(active()).toBe(options()[0])
    expect(onSend).not.toHaveBeenCalled()
  })

  it('a tap chooses and leaves the focus in the input', async () => {
    await mount()
    await type('see @a')
    const option = screen.getByRole('option')
    expect(fireEvent.mouseDown(option)).toBe(false)
    fireEvent.mouseUp(option)
    fireEvent.click(option)
    expect(input().value).toBe('see src/a.ts ')
    expect(document.activeElement).toBe(input())
  })

  it('closes when the caret leaves the word, the input loses the focus, or it is disabled', async () => {
    const { update } = await mount()
    const caret = (at: number) => { input().setSelectionRange(at, at); fireEvent.keyUp(input()) }
    await type('go /td')
    expect(options()).toEqual(['tdd'])
    caret(1)
    expect(options()).toEqual([])
    caret(6)
    expect(options()).toEqual(['tdd'])
    update({ disabled: true })
    expect(options()).toEqual([])
    update({})
    fireEvent.blur(input())
    expect(options()).toEqual([])
  })

  it('does not open for a draft that nobody typed, and Tab and Enter work as before', async () => {
    updateChatSession(handle, () => ({ draft: '/c' }))
    await mount()
    expect(options()).toEqual([])
    key('Tab')
    expect(onTab).toHaveBeenCalledTimes(1)
    key('Enter')
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it('closes when other text replaces the typed text', async () => {
    await mount()
    await type('/c')
    expect(options()).not.toEqual([])
    act(() => updateChatSession(handle, () => ({ draft: '/co' })))
    expect(options()).toEqual([])
  })

  it('nothing opens when the server gives no catalog', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    api.fetchComposerCatalog.mockRejectedValue(new Error('offline'))
    await mount()
    await type('/c')
    key('Enter')
    expect(onSend).toHaveBeenCalledTimes(1)
  })
})

describe('prompt history', () => {
  const items = [prompt(0, 'first'), prompt(5, 'an answer', 'assistant'), prompt(10, 'two\nlines'), prompt(20, '/tdd'), prompt(30, '/tdd')]

  it('Up goes back over the prompts, Down forward to the empty draft', async () => {
    const { update } = await mount({ items })
    expect(key('ArrowDown')).toBe(true)
    const walk = (name: string) => { key(name); return input().value }
    expect(walk('ArrowUp')).toBe('/tdd')
    expect(options()).toEqual([])
    expect(walk('ArrowUp')).toBe('two\nlines')
    expect(input().selectionStart).toBe(9)
    update({ items: [...items, prompt(40, 'newer')] }) // Does not move the place.
    expect(walk('ArrowUp')).toBe('first')
    expect(walk('ArrowUp')).toBe('first')
    expect(walk('ArrowDown')).toBe('two\nlines')
    expect(walk('ArrowDown')).toBe('/tdd')
    expect(walk('ArrowDown')).toBe('newer')
    expect(walk('ArrowDown')).toBe('')
    expect(getChatSession(handle).draft).toBe('')
  })

  it('passes a prompt that was sent twice with another between', async () => {
    await mount({ items: [prompt(0, 'a'), prompt(10, 'b'), prompt(20, 'a')] })
    const walk = (name: string) => { key(name); return input().value }
    expect(['ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowDown'].map(walk)).toEqual(['a', 'b', 'a', 'b', 'a', ''])
  })

  it('leaves the arrows to a draft that the user wrote or changed', async () => {
    await mount({ items })
    await type('mine')
    expect(key('ArrowUp')).toBe(true)
    await type('')
    key('ArrowUp')
    await type('/tdd now')
    expect(key('ArrowUp')).toBe(true)
    expect(input().value).toBe('/tdd now')
    await type('/tdd') // The same text again is the user's own.
    key('Escape') // The list of skills has the arrows first.
    expect(key('ArrowDown')).toBe(true)
    expect(input().value).toBe('/tdd')
  })

  it('leaves the arrows to a caret inside a recalled prompt, and to an IME', async () => {
    await mount({ items })
    expect(key('ArrowUp', { isComposing: true })).toBe(true)
    key('ArrowUp')
    key('ArrowUp')
    input().setSelectionRange(1, 1)
    expect(key('ArrowUp')).toBe(true)
    expect(input().value).toBe('two\nlines')
  })
})

describe('Escape', () => {
  it('stops the agent, and the draft stays', async () => {
    await mount({ works: true })
    await type('later')
    expect(key('Escape')).toBe(false)
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(input().value).toBe('later')
  })

  it('closes an open list first', async () => {
    await mount({ works: true })
    await type('/c')
    key('Escape')
    expect(onStop).not.toHaveBeenCalled()
    key('Escape')
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('does nothing while Stop is locked, held down, in an IME, or with no work', async () => {
    const { update } = await mount({ works: true, stopDisabled: true })
    key('Escape')
    update({ works: true })
    key('Escape', { repeat: true })
    key('Escape', { isComposing: true })
    update({})
    key('Escape')
    expect(onStop).not.toHaveBeenCalled()
  })
})

it('Alt+Enter is a new line at the caret', async () => {
  await mount()
  await type('ab')
  input().setSelectionRange(1, 1)
  fireEvent.select(input())
  expect(key('Enter', { altKey: true })).toBe(false)
  expect(onSend).not.toHaveBeenCalled()
  expect(input().value).toBe('a\nb')
  expect(input().selectionStart).toBe(2)
})

it('Alt+Enter is a new line also with an open list', async () => {
  await mount()
  await type('/c')
  expect(active()).toBe('compact')
  key('Enter', { altKey: true })
  expect(input().value).toBe('/c\n')
})
