// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { showBlocks, type Block } from '../previewBlocks'

const html = (...texts: string[]) => texts.map((text, i) => `<div data-source-line-start="${i + 1}">${text}</div>`).join('')
const page = (...texts: string[]) => {
  const body = document.createElement('div')
  let blocks: Block[] = []
  const prepared: string[] = []
  const show = (...next: string[]) => {
    blocks = showBlocks(body, blocks, html(...next), el => prepared.push(el.textContent!))
    return [...body.children] as HTMLElement[]
  }
  return { first: show(...texts), show, body, prepared }
}

describe('showBlocks', () => {
  it('keeps each block that did not change, with its new line', () => {
    const { first, show, prepared } = page('a', 'b', 'c', 'd')
    prepared.length = 0
    const next = show('new', 'a', 'b', 'C', 'd', 'end')
    expect(next.map(el => el.textContent)).toEqual(['new', 'a', 'b', 'C', 'd', 'end'])
    expect([next[1], next[2], next[4]]).toEqual([first[0], first[1], first[3]])
    expect(next[1]).toBe(first[0])
    expect(next[4]).toBe(first[3])
    expect(next[4]!.dataset.sourceLineStart).toBe('5')
    expect(prepared).toEqual(['new', 'C', 'end'])
  })

  it('takes no equal block for another one', () => {
    const { first, show } = page('x', 'Findings', 'y', 'Findings', 'z')
    const next = show('0', 'Findings', 'x', 'Findings', 'y', 'Findings', 'z', '1')
    expect(next.map(el => el.textContent).join()).toBe('0,Findings,x,Findings,y,Findings,z,1')
    expect(next[2]).toBe(first[0])
    expect(next[4]).toBe(first[2])
    expect(first).not.toContain(next[1])
    const again = page('A', 'Pending', 'B')
    expect(again.first).not.toContain(again.show('A', 'Pending', 'C', 'Pending', 'B')[1])
    const swapped = page('A', 'Pending', 'a', 'B', 'Pending', 'b')
    expect(swapped.first).not.toContain(swapped.show('B', 'Pending', 'b', 'A', 'Pending', 'a')[1])
  })

  it('follows a move and a removal', () => {
    const { first, show } = page('a', 'b', 'c', 'd')
    const next = show('c', 'a', 'e')
    expect(next.map(el => el.textContent)).toEqual(['c', 'a', 'e'])
    expect(next[0]).toBe(first[2])
    expect(next[1]).toBe(first[0])
    expect(show()).toEqual([])
  })
})
