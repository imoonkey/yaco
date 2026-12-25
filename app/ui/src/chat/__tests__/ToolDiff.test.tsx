// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ToolDiff } from '../ToolDiff'

const tokenized = vi.hoisted(() => vi.fn<(line: string) => void>())
vi.mock('../../lib/diffHighlight', async (load) => {
  const real = await load<typeof import('../../lib/diffHighlight')>()
  return { ...real, loadDiffHighlighter: async (path: string) => {
    const tokenize = await real.loadDiffHighlighter(path)
    return tokenize && ((line: string) => { tokenized(line); return line.length < 50_000 ? tokenize(line) : [{ text: line, cls: '' }] })
  } }
})
afterEach(cleanup)
const show = (text: string, path?: string) => render(<ToolDiff diff={{ text, added: 1, removed: 1 }} path={path} log={null} itemKey="1:0" />)
const lines = () => [...screen.getByLabelText('Diff').children] as HTMLElement[]
const colours = (line: HTMLElement) => [...line.querySelectorAll('[class]')].map(span => span.textContent)

it('has the colours of the code, and keeps the text and the sign of each line', async () => {
  const text = '@@ -1 +1 @@\n-const a = 1\n+const a = "b"\n return a'
  show(text, 'src/a.ts')
  await waitFor(() => expect(colours(lines()[1]!)).toContain('const'))
  expect(lines().map(line => line.textContent).join('\n')).toBe(text)
  expect(colours(lines()[2]!)).toContain('"b"')
  expect(colours(lines()[0]!)).toEqual([])
})

it('takes the language of each file from its head, and none below a gap', async () => {
  show('update /r/a.ts\n+const a = 1\nupdate /r/b.md → /r/c.py\n+def f():\n… [90 characters not shown]\n+def g():\nadd /r/d.unknownext\n+const x = 1')
  await waitFor(() => expect(colours(lines()[3]!)).toContain('def'))
  expect(colours(lines()[1]!)).toContain('const')
  expect(colours(lines()[5]!)).toEqual([])
  expect(colours(lines()[7]!)).toEqual([])
})

it('colours no gap, and no text that is so long that it would stop the page', async () => {
  show('-const a = 1\n… [90 characters not shown]\n+const b = 2', 'a.ts')
  await waitFor(() => expect(colours(lines()[0]!)).toContain('const'))
  expect(colours(lines()[1]!)).toEqual([])
  cleanup()
  show(`+const a = 1\n+${'x '.repeat(60_000)}`, 'a.ts')
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(colours(lines()[0]!)).toEqual([])
})
it('has no colours for a long text either when the cut one had them', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(`+const a = 1\n+${'x '.repeat(60_000)}`)))
  render(<ToolDiff diff={{ text: '+const a = 1\n… [90 characters not shown]', isCut: true, added: 1, removed: 0 }} path="a.ts" log={{ handle: 'a', logId: 'l' }} itemKey="1:0" />)
  await waitFor(() => expect(colours(lines()[0]!)).toContain('const'))
  fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
  await waitFor(() => expect(screen.queryByRole('button')).toBeNull())
  expect(lines()[1]!.querySelectorAll('*')).toHaveLength(0)
  expect(tokenized.mock.calls.every(([line]) => line.length < 50_000)).toBe(true)
})
it('draws the lines of a very long diff in few elements', () => {
  const text = `@@ -1 +1 @@\n${'+a\n'.repeat(6000)}-b`
  show(text)
  expect(lines()).toHaveLength(3)
  expect(lines().map(line => line.textContent).join('\n')).toBe(text)
})
