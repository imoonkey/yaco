// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useKeyboardViewport } from '../useKeyboardViewport'

const FULL = 850
const KEYBOARD = 336

let vv: EventTarget & { height: number; pageTop: number }

const css = (name: string) => document.documentElement.style.getPropertyValue(name)

/** What iOS does when the keyboard opens: a smaller viewport, panned by `pan`. */
function iosViewport(height: number, pan: number): void {
  vv.height = height
  vv.pageTop = pan
  vv.dispatchEvent(new Event('resize'))
}

function mount(surface: string): HTMLTextAreaElement {
  document.body.innerHTML = surface
  renderHook(() => useKeyboardViewport())
  return document.querySelector('textarea')!
}

const CHAT = '<div data-terminal-surface><textarea></textarea></div>'
const TERMINAL = '<div data-terminal-surface><div class="xterm"><textarea></textarea></div></div>'

beforeEach(() => {
  vi.useFakeTimers()
  vv = Object.assign(new EventTarget(), { height: FULL, pageTop: 0 })
  vi.stubGlobal('visualViewport', vv)
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('useKeyboardViewport', () => {
  it.each([0, 120, KEYBOARD])('fills the area above the keyboard after a pan of %d px', (pan) => {
    mount(CHAT).focus()
    iosViewport(FULL - KEYBOARD, pan)
    expect(css('--kb-viewport')).toBe(`${FULL - KEYBOARD}px`)
    expect(css('--kb-top')).toBe(`${pan}px`)
  })

  it('follows a pan that comes after the resize', () => {
    mount(CHAT).focus()
    iosViewport(FULL - KEYBOARD, 0)
    vv.pageTop = KEYBOARD
    vv.dispatchEvent(new Event('scroll'))
    expect(css('--kb-top')).toBe(`${KEYBOARD}px`)
  })

  it.each([[-40, 0], [KEYBOARD + 90, KEYBOARD]])('keeps the page inside its limits for an overscroll to %d', (pan, top) => {
    mount(CHAT).focus()
    iosViewport(FULL - KEYBOARD, pan)
    expect(css('--kb-top')).toBe(`${top}px`)
  })

  it('follows the pan while the height is only an estimate', () => {
    const input = mount(TERMINAL)
    input.focus()
    input.dispatchEvent(new Event('touchstart', { bubbles: true }))
    input.dispatchEvent(new Event('touchend', { bubbles: true }))
    vi.advanceTimersByTime(300)
    const height = parseFloat(css('--kb-viewport'))
    expect(height).toBeLessThan(FULL)
    vv.pageTop = 200
    vi.advanceTimersByTime(200)
    expect(css('--kb-top')).toBe('200px')
    expect(parseFloat(css('--kb-viewport'))).toBe(height)
  })

  describe('the estimate after a touch', () => {
    const touch = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true }))
    const tap = (el: Element) => { touch(el, 'touchstart'); touch(el, 'touchend') }

    it('comes when the focus moves to the terminal only after the touch', () => {
      const input = mount(TERMINAL)
      tap(input.parentElement!)
      vi.advanceTimersByTime(100)
      input.focus()
      expect(css('--kb-viewport')).toBe('')
      vi.advanceTimersByTime(300)
      expect(parseFloat(css('--kb-viewport'))).toBeLessThan(FULL)
    })

    it('does not come for another input', () => {
      const input = mount(CHAT)
      input.focus()
      tap(input)
      vi.advanceTimersByTime(300)
      expect(css('--kb-viewport')).toBe('')
    })

    it.each([
      ['before the touch', 0],
      ['in the wait', 100],
    ])('does not come when the keyboard opened %s', (_, opensAfter) => {
      const input = mount(TERMINAL)
      input.focus()
      if (opensAfter === 0) iosViewport(FULL - KEYBOARD, 0)
      tap(input)
      vi.advanceTimersByTime(opensAfter)
      if (opensAfter > 0) iosViewport(FULL - KEYBOARD, 0)
      vi.advanceTimersByTime(250 - opensAfter)
      if (opensAfter === 0) iosViewport(FULL, 0)
      vi.advanceTimersByTime(100)
      iosViewport(FULL, 0)
      expect(css('--kb-viewport')).toBe('')
    })
  })

  it('restores the page when the keyboard closes', () => {
    mount(CHAT).focus()
    iosViewport(FULL - KEYBOARD, KEYBOARD)
    iosViewport(FULL, 0)
    expect(css('--kb-viewport')).toBe('')
    expect(css('--kb-top')).toBe('')
  })

  describe('a tap on an input', () => {
    const touch = (el: Element, type: string, timeStamp: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'timeStamp', { value: timeStamp })
      el.dispatchEvent(event)
      return event
    }

    it('focuses it without a scroll of the page', () => {
      const input = mount(CHAT)
      const focus = vi.spyOn(input, 'focus')
      touch(input, 'touchstart', 1000)
      expect(touch(input, 'touchend', 1080).defaultPrevented).toBe(true)
      expect(focus).toHaveBeenCalledWith({ preventScroll: true })
      expect(document.activeElement).toBe(input)
    })

    it.each([
      ['it has the focus', CHAT, (el: HTMLTextAreaElement) => el.focus(), 80, false],
      ['it is disabled', CHAT, (el: HTMLTextAreaElement) => { el.disabled = true }, 80, false],
      ['it is a long press', CHAT, () => {}, 700, false],
      ['it is a scroll', CHAT, () => {}, 80, true],
      ['it is outside the terminal surface', '<textarea></textarea>', () => {}, 80, false],
    ])('is left to the browser when %s', (_, surface, prepare, duration, moved) => {
      const input = mount(surface)
      prepare(input)
      touch(input, 'touchstart', 1000)
      if (moved) touch(input, 'touchmove', 1010)
      expect(touch(input, 'touchend', 1000 + duration).defaultPrevented).toBe(false)
    })
  })

  describe('a turn to landscape', () => {
    const WIDE = 390
    const turn = (visible: number) => {
      vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(WIDE)
      window.dispatchEvent(new Event('orientationchange'))
      iosViewport(visible, 0)
      vi.advanceTimersByTime(600)
    }
    afterEach(() => { vi.restoreAllMocks() })

    it('with the keyboard open leaves the page above it', () => {
      mount(CHAT).focus()
      iosViewport(FULL - KEYBOARD, 0)
      turn(180)
      expect(css('--kb-viewport')).toBe('180px')
      iosViewport(WIDE, 0)
      expect(css('--kb-viewport')).toBe('')
    })

    it('without the keyboard is not taken for a keyboard of the size of the difference', () => {
      const input = mount(TERMINAL)
      input.focus()
      turn(WIDE)
      expect(css('--kb-viewport')).toBe('')
      input.dispatchEvent(new Event('touchstart', { bubbles: true }))
      input.dispatchEvent(new Event('touchend', { bubbles: true }))
      vi.advanceTimersByTime(300)
      expect(parseFloat(css('--kb-viewport'))).toBeGreaterThan(0)
    })
  })

  it('leaves other inputs to the browser', () => {
    mount('<textarea></textarea>').focus()
    iosViewport(FULL - KEYBOARD, KEYBOARD)
    expect(css('--kb-viewport')).toBe('')
    expect(css('--kb-top')).toBe('')
  })
})
