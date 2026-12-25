// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WorkspaceTextSearch } from '../WorkspaceTextSearch'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function stubSearch() {
  const urls: string[] = []
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    urls.push(url)
    const file = url.includes('worktree=') ? 'in-worktree.ts' : 'in-primary.ts'
    const lines = [
      { type: 'match', file, line: 1, matchedText: 'needle', text: 'needle' },
      { type: 'done', matchCount: 1, fileCount: 1, durationMs: 1 },
    ]
    return Promise.resolve(new Response(lines.map(l => JSON.stringify(l) + '\n').join('')))
  }))
  return urls
}

const search = (worktree: string | null) => (
  <WorkspaceTextSearch projectName="p" worktree={worktree} onOpenFileAtLine={() => {}} />
)

describe('WorkspaceTextSearch', () => {
  it('shows the results of the selected worktree after a switch', async () => {
    stubSearch()
    const { rerender } = render(search(null))
    const input = screen.getByPlaceholderText('Search in files...')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByText('in-primary.ts')

    rerender(search('/p/wt'))
    await screen.findByText('in-worktree.ts')
    expect(screen.queryByText('in-primary.ts')).toBeNull()
  })

  it('shows the reason of a search that fails', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ error: 'ripgrep (rg) is not installed' }, { status: 503 })))
    render(search(null))
    const input = screen.getByPlaceholderText('Search in files...')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByText('ripgrep (rg) is not installed')
  })

  it('searches 150 ms after the last key, and a new key stops the older search', async () => {
    vi.useFakeTimers()
    try {
      const signals: AbortSignal[] = []
      vi.stubGlobal('fetch', vi.fn((_url: string, { signal }: RequestInit) => { signals.push(signal!); return new Promise(() => {}) }))
      render(search(null))
      const input = screen.getByPlaceholderText('Search in files...')
      fireEvent.change(input, { target: { value: 'need' } })
      vi.advanceTimersByTime(149)
      expect(signals).toHaveLength(0)
      vi.advanceTimersByTime(1)
      expect(signals).toHaveLength(1)
      fireEvent.change(input, { target: { value: 'needl' } })
      expect(signals[0].aborted).toBe(true)
      expect(screen.getByText('Searching...')).toBeTruthy()
      fireEvent.change(input, { target: { value: 'ne' } })
      expect(screen.queryByText('Searching...')).toBeNull()
      vi.advanceTimersByTime(1000)
      expect(signals).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears the results when the query is deleted', async () => {
    const urls = stubSearch()
    render(search(null))
    const input = screen.getByPlaceholderText('Search in files...')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByText('in-primary.ts')

    fireEvent.change(input, { target: { value: '' } })
    await waitFor(() => expect(screen.queryByText('in-primary.ts')).toBeNull())
    expect(urls).toHaveLength(1)
  })
})

it('a key for an IME neither searches nor clears the text', () => {
  const urls = stubSearch()
  render(search(null))
  const input = screen.getByPlaceholderText<HTMLInputElement>('Search in files...')
  fireEvent.change(input, { target: { value: 'nihao' } })
  for (const key of ['Enter', 'Escape']) fireEvent.keyDown(input, { key, isComposing: true })
  expect(urls).toEqual([])
  expect(input.value).toBe('nihao')
})

it('an option searches again with all options that are set', async () => {
  const urls = stubSearch()
  render(search(null))
  fireEvent.change(screen.getByPlaceholderText('Search in files...'), { target: { value: 'needle' } })
  fireEvent.click(screen.getByTitle('Case Sensitive'))
  fireEvent.click(screen.getByTitle('Whole Word'))
  fireEvent.click(screen.getByTitle('Regular Expression'))
  fireEvent.click(screen.getByTitle('Regular Expression'))
  fireEvent.change(screen.getByPlaceholderText('*.ts'), { target: { value: '*.md' } })
  await screen.findByText('in-primary.ts')
  expect(urls).toHaveLength(1)
  expect(Object.fromEntries(new URL(urls[0], 'http://localhost').searchParams)).toEqual({ q: 'needle', caseSensitive: 'true', wholeWord: 'true', glob: '*.md', context: '0' })
})
