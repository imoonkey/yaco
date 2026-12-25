// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const offerCopy = vi.hoisted(() => vi.fn())
vi.mock('../offerCopy', () => ({ offerCopy }))
import { catchTyping, takeTyping } from '../earlyTyping'

const type = (text: string) => { (document.activeElement as HTMLTextAreaElement).value += text }
let coarse = false

beforeEach(() => {
  coarse = false
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({ matches: coarse }))
  document.body.innerHTML = '<button>New</button>'
  document.querySelector('button')!.focus()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); offerCopy.mockReset() })

it('gives what is typed after the click to the input of the new session, one time', () => {
  const typing = catchTyping()
  type('fix ')
  typing.giveTo('a')
  type('the bug')
  expect(takeTyping('b')).toBeNull()
  expect(takeTyping('a')).toEqual({ text: 'fix the bug', isPaste: false })
  expect(takeTyping('a')).toBeNull()
  expect(document.querySelector('textarea')).toBeNull()
  vi.runAllTimers()
  expect(offerCopy).not.toHaveBeenCalled()
})

it('offers the text when the start fails, and says nothing without a text', () => {
  const typing = catchTyping()
  type('fix it')
  typing.giveBack()
  expect(offerCopy).toHaveBeenCalledWith(expect.any(String), 'fix it')
  catchTyping().giveBack()
  expect(offerCopy).toHaveBeenCalledTimes(1)
})

it('offers the text when no input of the session comes', () => {
  const typing = catchTyping()
  type('fix it')
  typing.giveTo('a')
  vi.runAllTimers()
  expect(offerCopy).toHaveBeenCalledWith(expect.any(String), 'fix it')
  expect(takeTyping('a')).toBeNull()
})

it('leaves the focus on a touch screen', () => {
  coarse = true
  catchTyping()
  expect(document.activeElement?.tagName).toBe('BUTTON')
})

it('Tab does not leave the field', () => {
  catchTyping()
  expect(document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', cancelable: true }))).toBe(false)
})
