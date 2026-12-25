// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const offerCopy = vi.hoisted(() => vi.fn())
vi.mock('../offerCopy', () => ({ offerCopy }))
import { catchTyping, onTypingGiven, takeTyping } from '../earlyTyping'

const type = (text: string) => { (document.activeElement as HTMLTextAreaElement).value += text }
let coarse = false
const retry = vi.fn()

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
  expect(takeTyping('b', retry)).toBeNull()
  expect(takeTyping('a', retry)).toEqual({ text: 'fix the bug', isPaste: false })
  expect(takeTyping('a', retry)).toBeNull()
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
  expect(takeTyping('a', retry)).toBeNull()
})

it('leaves the focus on a touch screen', () => {
  coarse = true
  catchTyping()
  expect(document.activeElement?.tagName).toBe('BUTTON')
})

it('takes the focus on a touch screen for an answer, so that the keyboard opens', () => {
  coarse = true
  catchTyping({ withKeyboard: true })
  expect(document.activeElement?.tagName).toBe('TEXTAREA')
})

it('tells the input that is on the page already', () => {
  const take = vi.fn()
  const end = onTypingGiven('a', take)
  catchTyping().giveTo('b')
  expect(take).not.toHaveBeenCalled()
  catchTyping().giveTo('a')
  expect(take).toHaveBeenCalledOnce()
  end()
  catchTyping().giveTo('a')
  expect(take).toHaveBeenCalledOnce()
})

it('keeps the words of a click before for the same session', () => {
  const first = catchTyping()
  type('yes, ')
  first.giveTo('a', { afterDraft: true })
  const second = catchTyping()
  type('tomorrow')
  second.giveTo('a', { afterDraft: true })
  expect(takeTyping('a', retry)).toEqual({ text: 'yes, tomorrow', isPaste: false, afterDraft: true })
  expect(document.querySelector('textarea')).toBeNull()
  vi.runAllTimers()
  expect(offerCopy).not.toHaveBeenCalled()
})

it('Tab does not leave the field', () => {
  catchTyping()
  expect(document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', cancelable: true }))).toBe(false)
})

it('waits for the end of a composition, also after the time limit', () => {
  const typing = catchTyping()
  const field = document.activeElement!
  type("修复ni'hao")
  field.dispatchEvent(new Event('compositionstart'))
  typing.giveTo('a')
  expect(takeTyping('a', retry)).toBeNull()
  vi.runAllTimers()
  expect(document.activeElement).toBe(field)
  expect(offerCopy).not.toHaveBeenCalled()
  ;(field as HTMLTextAreaElement).value = '修复你好'
  field.dispatchEvent(new Event('compositionend'))
  expect(retry).toHaveBeenCalledOnce()
  expect(takeTyping('a', retry)).toEqual({ text: '修复你好', isPaste: false })
  vi.runAllTimers()
  expect(offerCopy).not.toHaveBeenCalled()
})

it('offers the text of a composition at its end when the start fails', () => {
  const typing = catchTyping()
  const field = document.activeElement as HTMLTextAreaElement
  type("ni'hao")
  field.dispatchEvent(new Event('compositionstart'))
  typing.giveBack()
  expect(offerCopy).not.toHaveBeenCalled()
  field.value = '你好'
  field.dispatchEvent(new Event('compositionend'))
  expect(offerCopy).toHaveBeenCalledExactlyOnceWith(expect.any(String), '你好')
})
