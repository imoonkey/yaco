// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { writeTextToClipboard } from '../clipboard'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  Reflect.deleteProperty(document, 'execCommand')
})

it.each([
  ['a copy', () => true, true],
  ['a refusal', () => { throw new Error('refused') }, false],
])('the fallback leaves the focus where it was after %s', async (_name, execCommand, copied) => {
  // As in Chromium, which jsdom does not follow here.
  vi.spyOn(HTMLTextAreaElement.prototype, 'select').mockImplementation(function (this: HTMLTextAreaElement) { this.focus() })
  Object.assign(document, { execCommand: vi.fn(execCommand) })
  document.body.innerHTML = '<textarea></textarea>'
  const input = document.querySelector('textarea')!
  input.focus()

  expect(await writeTextToClipboard('text')).toBe(copied)
  expect(document.activeElement).toBe(input)
  expect(document.querySelectorAll('textarea')).toHaveLength(1)
})
