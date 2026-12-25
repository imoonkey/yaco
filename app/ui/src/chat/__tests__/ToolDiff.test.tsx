// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ToolDiff } from '../ToolDiff'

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
it('draws the lines of a very long diff in few elements', () => {
  const text = `@@ -1 +1 @@\n${'+a\n'.repeat(6000)}-b`
  show(text)
  expect(lines()).toHaveLength(3)
  expect(lines().map(line => line.textContent).join('\n')).toBe(text)
})
