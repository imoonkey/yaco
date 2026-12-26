// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WorkspaceTextSearch } from '../WorkspaceTextSearch'

let touch = false
vi.mock('../../hooks/useIsMobile', () => ({ useIsTouch: () => touch }))
let project = 'p'
let count = 0
beforeEach(() => { touch = false; project = `p${++count}` })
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
  <WorkspaceTextSearch projectName={project} worktree={worktree} onOpenFileAtLine={() => {}} />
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

describe('a search that opens again', () => {
  const leave = async () => {
    const urls = stubSearch()
    const { unmount } = render(search(null))
    fireEvent.change(screen.getByRole('textbox', { name: 'Search in files...' }), { target: { value: 'needle' } })
    fireEvent.click(screen.getByTitle('Whole Word'))
    await screen.findByText('in-primary.ts')
    const list = screen.getByText('in-primary.ts').closest('.overflow-y-auto')!
    list.scrollTop = 40
    fireEvent.scroll(list)
    unmount()
    urls.length = 0
    return urls
  }

  it('has its text, options, results and place, and the next key replaces the text', async () => {
    const urls = await leave()
    render(search(null))
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Search in files...' })
    expect(input.value).toBe('needle')
    expect(document.activeElement).toBe(input)
    expect(input.selectionEnd! - input.selectionStart!).toBe(6)
    const row = await screen.findByText('in-primary.ts')
    expect(urls).toEqual([expect.stringMatching(/q=needle.*wholeWord=true/)])
    await waitFor(() => expect(row.closest('.overflow-y-auto')!.scrollTop).toBe(40))
  })

  it('does not open the keyboard of a phone over the results', async () => {
    await leave()
    touch = true
    render(search(null))
    await screen.findByText('in-primary.ts')
    expect(document.activeElement).toBe(document.body)
  })

  it('has a short text that the user sent with Enter', async () => {
    stubSearch()
    const { unmount } = render(search(null))
    const input = screen.getByRole('textbox', { name: 'Search in files...' })
    fireEvent.change(input, { target: { value: 'id' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByText('in-primary.ts')
    unmount()
    render(search(null))
    await screen.findByText('in-primary.ts')
  })

  it('is not the search of another project', async () => {
    await leave()
    project = 'other'
    render(search(null))
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Search in files...' }).value).toBe('')
  })
})
