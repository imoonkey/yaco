// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MarkdownText } from '../../chat/MarkdownText'
import { MarkdownPreview } from '../MarkdownPreview'

vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
vi.stubGlobal('matchMedia', () => ({ matches: false }))
vi.stubGlobal('CSS', { escape: (id: string) => id }) // jsdom has none.
afterEach(cleanup)

const preview = (content: string) =>
  render(<MarkdownPreview content={content} filePath="docs/a.md" projectName="p" viewportLine={1} />).container

it('drops what a file could run or send from the page of the app', () => {
  const el = preview([
    '<img src="x.png" onerror="run()">',
    '# Title <img src=x onerror=run()>',
    '<svg onload="run()"><script>run()</script></svg>',
    '<iframe srcdoc="<script>parent.run()</script>"></iframe>',
    '<style>body { display: none }</style>',
    '<form action="/api/projects" method="post"><button>Go</button></form>',
    '<button popovertarget="x">Open</button><div popover id="x">box</div>',
    '<button commandfor="y" command="show-modal">Open</button><dialog id="y">box</dialog>',
    '[link](javascript:run()) <a href="javascript:run()">html</a>',
  ].join('\n\n'))
  for (const text of ['Title', 'link', 'html', 'Go']) expect(el.textContent).toContain(text)
  expect(el.querySelector('script, iframe, style, form')).toBeNull()
  expect(el.querySelector('[popover], [popovertarget], [command]')).toBeNull()
  for (const node of el.querySelectorAll('*')) {
    for (const { name, value } of node.attributes) {
      expect(name).not.toMatch(/^on/)
      expect(value).not.toMatch(/javascript:/)
    }
  }
})

it('keeps the HTML that documents use', () => {
  const el = preview([
    '# Two words',
    '<details open><summary>More</summary>text</details>',
    '<img src="logo.png" width="80" align="right">',
    '> <mark>**Q1**</mark> new',
    '```mermaid\ngraph TD\n```',
    '- [x] done',
  ].join('\n\n'))
  expect(el.querySelector('h1')!.id).toBe('two-words')
  expect(el.querySelector('details[open] summary')!.textContent).toBe('More')
  expect(el.querySelector('img')!.getAttribute('width')).toBe('80')
  expect(el.querySelector('img')!.getAttribute('src')).toBe('/api/files/p/raw?path=docs%2Flogo.png')
  expect(el.querySelector('blockquote.discuss-new mark')).not.toBeNull()
  expect(el.querySelector('input[type=checkbox][checked]')).not.toBeNull()
  expect(el.querySelector('.markdown-block[data-source-line-start="3"]')).not.toBeNull()
})

it('opens the link of an SVG in a new tab, without a handle on the app', () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const el = preview('<svg><a xlink:href="https://other.example" target="x"><text>go</text></a></svg>')
  expect(fireEvent.click(el.querySelector('text')!)).toBe(false) // The browser does not follow it.
  expect(open).toHaveBeenCalledWith('https://other.example', '_blank', 'noopener')
  expect(el.querySelector('svg a')!.getAttribute('rel')).toBe('noopener noreferrer')
})

it('drops an event handler in the HTML of a chat message', () => {
  const { container } = render(<MarkdownText text="hi" render={text => `<p onclick="run()">${text}</p><a href="https://a.example" target="_blank">x</a>`} />)
  expect(container.querySelector('p')!.outerHTML).toBe('<p>hi</p>')
  expect(container.querySelector('a')!.target).toBe('_blank')
})

it('follows a link to a file and a line, also one that looks like a scheme', () => {
  const onNavigateToFile = vi.fn()
  const el = render(<MarkdownPreview content="[one](a.ts:60) [two](../b.md#x--y)" filePath="docs/a.md" projectName="p" viewportLine={1} onNavigateToFile={onNavigateToFile} />).container
  for (const link of el.querySelectorAll('a')) fireEvent.click(link)
  expect(onNavigateToFile.mock.calls).toEqual([[{ path: 'docs/a.ts', line: 60 }], [{ path: 'b.md', anchor: 'x--y' }]])
})

it('makes a file in backticks a control, but not in a link, in a code block or outside of the project', () => {
  const open = vi.fn()
  const follow = vi.fn()
  const text = '<a class="chat-path" href="guide.md">other.ts:4</a> <a class="chat-path" href="#">made.ts:9</a> See `src/a.ts:4`, [`b.ts:5`](b.ts:5), `/etc/x.conf:1` and `npm test`.\n\n```\nc.ts:6\n```'
  const el = render(<MarkdownPreview content={text} filePath="docs/a.md" projectName="p" viewportLine={1} fileRefs={{ place: { root: '/r', folder: '/r/docs' }, open }} onNavigateToFile={follow} />).container
  const controls = [...el.querySelectorAll('[role="button"]')]
  expect(controls.map(control => control.textContent)).toEqual(['src/a.ts:4'])
  fireEvent.click(el.querySelector('[href="guide.md"]')!)
  expect(follow).toHaveBeenCalledWith({ path: 'docs/guide.md' })
  fireEvent.click(screen.getByText('made.ts:9'))
  fireEvent.click(controls[0]!.firstChild!)
  expect(open.mock.calls).toEqual([[{ name: 'src/a.ts', folder: '/r/docs', line: 4 }]])
})
