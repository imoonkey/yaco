// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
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
    '[link](javascript:run()) <a href="javascript:run()">html</a>',
  ].join('\n\n'))
  expect(el.querySelector('script, iframe, style, form')).toBeNull()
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
