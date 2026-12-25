import { describe, expect, it } from 'vitest'
import { easeScroll } from '../easeScroll'

/** `limit` is the end of the content. */
const scroller = (whole: boolean, limit = Infinity) => {
  let top = 0
  return {
    get scrollTop() { return top },
    set scrollTop(v: number) { top = Math.min(limit, whole ? Math.trunc(v) : v) },
  } as Element
}

describe('easeScroll', () => {
  for (const whole of [false, true]) {
    it(`comes to its target in both directions, with ${whole ? 'full' : 'parts of'} pixels`, () => {
      const el = scroller(whole)
      for (const target of [1000.3, 20.7]) {
        let frames = 0
        while (!easeScroll(el, target)) if (++frames > 100) throw new Error(`still at ${el.scrollTop}`)
        expect(Math.abs(el.scrollTop - target)).toBeLessThan(1)
      }
    })
  }

  it('stops at the end of the content, when the target is below it', () => {
    const el = scroller(true, 300)
    let frames = 0
    while (!easeScroll(el, 1000)) if (++frames > 100) throw new Error('no end')
    expect(el.scrollTop).toBe(300)
  })
})
