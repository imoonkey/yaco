// @vitest-environment jsdom
//
// FileSearch (quick-open) Cmd+Enter test (design §F): plain Enter previews the
// highlighted file via onSelect; Cmd+Enter on a FILE routes to onOpenToSide so
// the keyboard chord splits the active editor instead. Both close the overlay.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileSearch } from '../WorkspaceSearch'
import type { SearchEntry } from '../../lib/fuzzySearch'

const FILE: SearchEntry = { name: 'a.ts', path: 'src/a.ts', type: 'file' }

// Serve the index synchronously from cache so no async fetch races the keydown.
const index = vi.hoisted(() => ({ cached: [] as SearchEntry[], fetched: Promise.resolve([] as SearchEntry[]) }))
vi.mock('../quickOpenIndex', () => ({
  getCached: () => index.cached,
  fetchIndex: () => index.fetched,
}))
beforeEach(() => { index.cached = [FILE]; index.fetched = Promise.resolve([FILE]) })

// jsdom has no layout engine; the result-scroll effect calls scrollIntoView.
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(cleanup)

function renderSearch() {
  const onSelect = vi.fn()
  const onOpenToSide = vi.fn()
  const onClose = vi.fn()
  render(
    <FileSearch
      projectName="p"
      recentFiles={[FILE.path]}
      onSelect={onSelect}
      onOpenToSide={onOpenToSide}
      onClose={onClose}
    />,
  )
  // Empty query → the one recent file is highlighted at index 0.
  const input = screen.getByPlaceholderText('Search files...') as HTMLInputElement
  return { onSelect, onOpenToSide, onClose, input }
}

describe('FileSearch — quick-open Cmd+Enter open-to-side', () => {
  it('Cmd+Enter opens the highlighted file to the side (not preview) and closes', () => {
    const { onSelect, onOpenToSide, onClose, input } = renderSearch()
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', metaKey: true })
    expect(onOpenToSide).toHaveBeenCalledWith(FILE)
    expect(onSelect).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('plain Enter still previews the file via onSelect', () => {
    const { onSelect, onOpenToSide, onClose, input } = renderSearch()
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith(FILE)
    expect(onOpenToSide).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('FileSearch — selected row', () => {
  const OTHER: SearchEntry = { name: 'b.ts', path: 'src/b.ts', type: 'file' }

  it('does not select a row that appears under a pointer at rest', () => {
    index.cached = [FILE, OTHER]
    const { onSelect, input } = renderSearch()
    fireEvent.change(input, { target: { value: 'ts' } })
    fireEvent.mouseEnter(document.querySelector('[data-search-result-idx="1"]')!)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith(FILE)
  })

  it('opens the last row when the list became shorter than the selection', async () => {
    index.cached = [FILE, OTHER]
    let load!: (files: SearchEntry[]) => void
    index.fetched = new Promise(resolve => { load = resolve })
    const { onSelect, input } = renderSearch()
    fireEvent.change(input, { target: { value: 'ts' } })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    await act(async () => { load([FILE]) })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith(FILE)
  })
})

it.each([{ isComposing: true }, { keyCode: 229 }])('an Enter or an arrow for an IME (%j) opens nothing and keeps the list', (ime) => {
  const { onSelect, onClose, input } = renderSearch()
  expect(fireEvent.keyDown(input, { key: 'ArrowDown', ...ime })).toBe(true)
  fireEvent.keyDown(input, { key: 'Enter', ...ime })
  expect(onSelect).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
})
