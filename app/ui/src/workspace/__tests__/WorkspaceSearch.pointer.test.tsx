// @vitest-environment jsdom
//
// The rows for a new query render later than the query (useDeferredValue), so for a
// moment the rows of the old query can come below a pointer that does not move. The
// events are native and outside of act(), which would hide that moment.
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
const pressEnter = () =>
  screen.getByPlaceholderText('Search files...').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  Element.prototype.scrollIntoView = vi.fn()
  onSelect.mockClear()
  render(<FileSearch projectName="p" recentFiles={FILES.map(f => f.path)} onSelect={onSelect} onClose={() => {}} />)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('Enter opens the match when an old row comes below a resting pointer', async () => {
  const input = screen.getByPlaceholderText<HTMLInputElement>('Search files...')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'b')
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await Promise.resolve()
  expect(rows()).toHaveLength(4)
  pointer('mouseover')
  await waitFor(() => expect(rows()).toHaveLength(1))
  pressEnter()
  expect(onSelect).toHaveBeenCalledWith(FILES[1])
})

it('Enter opens the row that the pointer moved to', async () => {
  pointer('mouseover')
  pointer('mousemove')
  await waitFor(() => expect(rows()[3].className).toContain('bg-[var(--sol-blue)]'))
  pressEnter()
  expect(onSelect).toHaveBeenCalledWith(FILES[3])
})
