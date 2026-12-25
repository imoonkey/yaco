import { describe, expect, it } from 'vitest'
import { around, isUserPrompt, stopAbove, landingShift, promptLabel, type Prompt } from '../promptNav'
import { liveItems, type ChatItem } from '../transcript'

const places = [{ key: 'a', top: -900 }, { key: 'b', top: -300 }, { key: 'c', top: 200 }]
const user = (offset: number, text: string, leaves?: number): ChatItem => ({ key: `${offset}:0`, ts: null, kind: 'user', text, ...(leaves !== undefined && { leaves }) })

describe('around', () => {
  it('inside an answer, the previous prompt is the one that it answers', () => {
    expect(around(places, null)).toEqual({ previous: 'b', current: 'b', next: 'c' })
  })
  it('a prompt at the line is the current one, and no neighbour', () => {
    const at = places.map(({ key, top }) => ({ key, top: top + 308.4 }))
    expect(around(at, null)).toEqual({ previous: 'a', current: 'b', next: 'c' })
  })
  it('above the first loaded prompt nothing is known', () => {
    expect(around([{ key: 'c', top: 200 }], null)).toEqual({ previous: undefined, current: undefined, next: 'c' })
  })
  it('goes on from where a jump went, also when that did not reach the top or passed it', () => {
    expect(around(places, 'c')).toEqual({ previous: 'b', current: 'c', next: undefined })
    expect(around(places, 'b')).toEqual({ previous: 'a', current: 'b', next: 'c' })
  })
  it('a landing that is not drawn any more says nothing', () => {
    expect(around(places, 'gone')).toEqual(around(places, null))
  })
})

describe('landingShift', () => {
  it('puts the prompt at the top', () => expect(landingShift(-500, -440, 600)).toBe(-508))
  it('puts the answer to a tall prompt at the middle', () => expect(landingShift(100, 600, 600)).toBe(300))
  it('needs no answer', () => expect(landingShift(100, null, 600)).toBe(92))
})

describe('the prompts of a page', () => {
  it('are those of the user that were not taken back', () => {
    const items = [user(1, 'old'), user(2, 'typo'), user(3, 'fixed', 2), { key: '4:0', ts: null, kind: 'assistant', text: 'x' } as ChatItem]
    expect(liveItems(items).filter(isUserPrompt).map(({ text }) => text)).toEqual(['old', 'fixed'])
  })
  it('have a label of one line, without the marks of images unless that is all', () => {
    expect(promptLabel(user(1, 'See [Image #1]\n  this') as Prompt)).toBe('See this')
    expect(promptLabel(user(1, '[Image #1]') as Prompt)).toBe('[Image #1]')
  })
})

describe('the way up', () => {
  const answer = { key: 'z', top: -120 }
  it('goes first to the start of the last answer, when that is above the view', () => {
    expect(stopAbove(places, answer, null, 300)).toBe('z')
  })
  it('leaves it out when the prompt and the start of its answer are in one view', () => {
    expect(stopAbove(places, answer, null, 400)).toBe('b')
  })
  it('then to the prompt', () => {
    expect(stopAbove(places, { ...answer, top: 8 }, 'z', 300)).toBe('b')
  })
  it('knows no answer that is in view, or above the prompt that the user would get', () => {
    expect(stopAbove(places, { ...answer, top: 40 }, null, 300)).toBe('b')
    expect(stopAbove(places, { ...answer, top: -700 }, null, 300)).toBe('b')
    expect(stopAbove(places, null, null, 300)).toBe('b')
  })
  it('goes on from the prompt of a jump that did not reach the top', () => {
    expect(stopAbove(places, answer, 'c', 300)).toBe('b')
  })
})
