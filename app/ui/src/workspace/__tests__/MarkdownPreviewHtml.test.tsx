// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { MarkdownText } from '../../chat/MarkdownText'
import { MarkdownPreview } from '../MarkdownPreview'

vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
vi.stubGlobal('matchMedia', () => ({ matches: false }))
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
