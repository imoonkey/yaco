// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CompareRefPicker } from '../CompareRefPicker'

// jsdom has no layout.
Element.prototype.scrollIntoView = () => {}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('lists the refs of the open worktree', async () => {
  const fetchMock = vi.fn(async (_url: string) => Response.json({ branches: [], tags: [], recentCommits: [] }))
  vi.stubGlobal('fetch', fetchMock)
  render(<CompareRefPicker base="main" compare="HEAD" onChange={vi.fn()} projectName="p" worktree="/repo/wt" />)
  fireEvent.click(screen.getByText('main'))
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  const url = new URL(fetchMock.mock.calls[0][0], 'http://localhost')
  expect(url.pathname).toBe('/api/git/p/refs')
  expect(url.searchParams.get('worktree')).toBe('/repo/wt')
})

it('an Enter for an IME selects no ref', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ branches: ['dev'], tags: [], recentCommits: [] }))
  const onChange = vi.fn()
  render(<CompareRefPicker base="main" compare="HEAD" onChange={onChange} projectName="p" worktree="/repo/wt" />)
  fireEvent.click(screen.getByText('main'))
  await screen.findByText('dev')
  const input = screen.getByRole('textbox')
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onChange).toHaveBeenCalled()
})

it('each row changes its own ref, and a click in the list keeps it open', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ branches: ['dev'], tags: [], recentCommits: [] }))
  const onChange = vi.fn()
  render(<CompareRefPicker base="main" compare="HEAD~1" onChange={onChange} projectName="p" worktree={null} />)
  for (const [row, refs] of [['main', ['dev', 'HEAD~1']], ['HEAD~1', ['main', 'dev']]] as const) {
    fireEvent.click(screen.getByText(row))
    fireEvent.click(screen.getByRole('textbox'))
    fireEvent.click(await screen.findByText('dev'))
    expect(onChange).toHaveBeenLastCalledWith(...refs)
    expect(screen.queryByRole('textbox')).toBeNull()
  }
})
