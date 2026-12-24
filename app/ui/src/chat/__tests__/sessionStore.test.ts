// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chatOwner, getChatSession, renameChatSessions, updateChatSession } from '../sessionStore'
import { attachImages } from '../images'

const uploadImage = vi.hoisted(() => vi.fn())
vi.mock('../../hooks/useApi', () => ({ uploadImage }))

let n = 0
/** Names that no test used before: the store lives as long as the page. */
const names = (...keys: string[]) => { n++; return keys.map(key => `${key}-${n}`) }
const write = (handle: string, draft: string) => updateChatSession(handle, () => ({ draft }))
const draft = (handle: string) => getChatSession(handle).draft
const stored = (handle: string) => localStorage.getItem(`yaco-chat-draft:${handle}`)

beforeEach(() => { localStorage.clear() })

describe('a renamed session', () => {
  it('takes its draft, its images and its sent messages, and a new one with the old name gets none', () => {
    const [a, b] = names('a', 'b')
    const sent = [{ id: 1, text: 'go', state: 'pending' as const, queued: false, logId: null, after: 0 }]
    updateChatSession(a, () => ({ draft: 'text', images: ['i.png'], sent }))
    renameChatSessions(new Map([[a, b]]))
    expect(getChatSession(b)).toMatchObject({ draft: 'text', images: ['i.png'], sent })
    expect(getChatSession(a)).toMatchObject({ draft: '', images: [], sent: [] })
    expect(Object.keys(localStorage).sort()).toEqual([`yaco-chat-draft:${b}`, `yaco-chat-images:${b}`, `yaco-chat-sent:${b}`])
  })

  it('takes a draft that this page did not load yet', () => {
    const [a, b] = names('a', 'b')
    localStorage.setItem(`yaco-chat-draft:${a}`, 'from before the reload')
    write(b, 'of an old session with this name')
    renameChatSessions(new Map([[a, b]]))
    expect(draft(b)).toBe('from before the reload')
    expect(draft(a)).toBe('')
  })

  it('a second report of the rename, or the one of another window, loses nothing', () => {
    const [a, b] = names('a', 'b')
    write(a, 'text')
    renameChatSessions(new Map([[a, b]]))
    getChatSession(a) // As a pane that still shows the old name.
    renameChatSessions(new Map([[a, b]]))
    expect([draft(b), stored(b)]).toEqual(['text', 'text'])

    const [c, d] = names('c', 'd')
    getChatSession(c)
    localStorage.setItem(`yaco-chat-draft:${d}`, 'moved by another window')
    renameChatSessions(new Map([[c, d]]))
    expect(draft(d)).toBe('moved by another window')
  })

  it('two sessions can take the name of each other', () => {
    const [a, b, c] = names('a', 'b', 'c')
    write(a, 'one')
    write(b, 'two')
    renameChatSessions(new Map([[a, b], [b, c]]))
    expect([a, b, c].map(draft)).toEqual(['', 'one', 'two'])
    renameChatSessions(new Map([[c, b], [b, c]]))
    expect([b, c].map(draft)).toEqual(['two', 'one'])
    expect([b, c].map(stored)).toEqual(['two', 'one'])
  })

  it('what was under way ends under the new name', async () => {
    const [a, b] = names('a', 'b')
    let uploaded = (_: string) => {}
    uploadImage.mockReturnValue(new Promise<string>((resolve) => { uploaded = resolve }))
    const attached = attachImages(a, [new File(['x'], 'x.png')])
    const owner = chatOwner(a)
    renameChatSessions(new Map([[a, b]]))
    uploaded('x.png')
    await attached
    expect(getChatSession(b)).toMatchObject({ images: ['x.png'], uploading: 0 })
    expect(getChatSession(a)).toMatchObject({ images: [], uploading: 0 })
    expect([owner.name, chatOwner(a).name]).toEqual([b, a])
  })
})
