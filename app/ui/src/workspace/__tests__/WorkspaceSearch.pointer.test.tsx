// @vitest-environment jsdom
//
// Native events outside of act(): act() would also flush a render that React puts off,
// and hide what a key press or the pointer meets directly after a typed letter.
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FileSearch } from '../WorkspaceSearch'
import type { SearchEntry } from '../../lib/fuzzySearch'

const FILES: SearchEntry[] = ['a.ts', 'b.ts', 'c.ts', 'd.ts'].map(name => ({ name, path: name, type: 'file' }))

vi.mock('../quickOpenIndex', () => ({
  getCached: () => FILES,
  fetchIndex: () => new Promise(() => {}),
}))

const onSelect = vi.fn()
const rows = () => document.querySelectorAll('[data-search-result-idx]')
const pointer = (type: string) =>
  rows()[3].dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: document.body }))
const input = () => screen.getByPlaceholderText<HTMLInputElement>('Search files...')
const pressEnter = () => input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
async function type(query: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), query)
  input().dispatchEvent(new Event('input', { bubbles: true }))
  await Promise.resolve()
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  Element.prototype.scrollIntoView = vi.fn()
  onSelect.mockClear()
  render(<FileSearch projectName="p" recentFiles={FILES.map(f => f.path)} onSelect={onSelect} onClose={() => {}} />)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('Enter directly after a letter opens the match of the new query', async () => {
  await type('b')
  pressEnter()
  expect(onSelect).toHaveBeenCalledWith(FILES[1])
})

it('a row that comes below a resting pointer does not take the selection', async () => {
  await type('ts')
  pointer('mouseover')
  await new Promise(resolve => setTimeout(resolve, 20))
  pressEnter()
  expect(onSelect).toHaveBeenCalledWith(FILES[0])
})

it('Enter opens the row that the pointer moved to', async () => {
  pointer('mouseover')
  pointer('mousemove')
  await waitFor(() => expect(rows()[3].className).toContain('bg-[var(--sol-blue)]'))
  pressEnter()
  expect(onSelect).toHaveBeenCalledWith(FILES[3])
})
