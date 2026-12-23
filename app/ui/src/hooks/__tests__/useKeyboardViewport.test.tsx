// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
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

  it('restores the page when the keyboard closes', () => {
    mount(CHAT).focus()
    iosViewport(FULL - KEYBOARD, KEYBOARD)
    iosViewport(FULL, 0)
    expect(css('--kb-viewport')).toBe('')
    expect(css('--kb-top')).toBe('')
  })

  it('leaves other inputs to the browser', () => {
    mount('<textarea></textarea>').focus()
    iosViewport(FULL - KEYBOARD, KEYBOARD)
    expect(css('--kb-viewport')).toBe('')
    expect(css('--kb-top')).toBe('')
  })
})
