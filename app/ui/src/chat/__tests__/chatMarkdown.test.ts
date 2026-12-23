// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { renderChatMarkdown } from '../chatMarkdown'

function render(text: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = renderChatMarkdown(text)
  return root
}

describe('untrusted text', () => {
  const PAYLOAD = '<img src=x onerror=alert(1)>'
  // Each place where markdown puts source text into HTML. The unclosed `<pre>`
  // forms switch the stock lexer to a raw mode that does not escape.
  it.each([
    PAYLOAD,
    `text ${PAYLOAD} text`,
    `# ${PAYLOAD}`,
    `> ${PAYLOAD}`,
    `- ${PAYLOAD}`,
    `| a |\n|---|\n| ${PAYLOAD} |`,
    `[${PAYLOAD}](https://a.test)`,
    `![${PAYLOAD}](https://a.test)`,
    `\`${PAYLOAD}\``,
    `\`\`\`${PAYLOAD}\n${PAYLOAD}\n\`\`\``,
    `<pre><img src=x onerror=alert(1) \n</pre>`,
    `a <pre> <img src=x onerror=alert(1) // </pre> b > c`,
    `<script>alert(1)</script>`,
    `<a href="javascript:alert(1)">x</a>`,
    `<!-- ${PAYLOAD} -->`,
    `---\nx: ${PAYLOAD}\n---`,
    `[a](https://a.test "${PAYLOAD}")`,
    `[a](https://a.test/"onmouseover="alert\\(1\\))`,
  ])('makes no element or handler from %j', (text) => {
    const root = render(text)
    expect(root.querySelector('img, script, iframe, svg, style')).toBeNull()
    for (const element of root.querySelectorAll('*')) {
      expect(element.getAttributeNames().filter(name => name.startsWith('on'))).toEqual([])
    }
  })

  it('shows a tag as text', () => {
    expect(render(`see ${PAYLOAD}`).textContent).toContain(PAYLOAD)
  })

  it.each(['javascript:alert(1)', 'JaVaScript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', 'src/app.ts', '//evil.test', ' javascript:alert(1)'])(
    'leaves the label of %j without a link', (href) => {
      const root = render(`[label](<${href}>)`)
      expect(root.querySelector('a')).toBeNull()
      expect(root.textContent).toContain('label')
    })

  it.each(['https://a.test/?a=1&b=2', 'http://a.test/', 'mailto:a@b.test'])('opens %s in a new tab', (href) => {
    const link = render(`[label](${href})`).querySelector('a')!
    expect(link.getAttribute('href')).toBe(href)
    expect(link.target).toBe('_blank')
    expect(link.rel).toBe('noopener noreferrer')
  })

  it('links an image and does not load it', () => {
    const root = render('![plot](https://a.test/p.png)')
    expect(root.querySelector('a')!.textContent).toBe('plot')
    expect(root.querySelector('img')).toBeNull()
  })
})

it.each(['> ', '- '])('shows text that nests %j too deep to parse as it is', (mark) => {
  const text = `${mark.repeat(3000)}<img src=x>`
  const root = render(text)
  expect(root.querySelector('pre')!.textContent).toBe(text)
  expect(root.querySelector('img')).toBeNull()
})

describe('markdown', () => {
  it('renders inline marks in a heading, code, tables and line breaks', () => {
    const root = render('## A **b**\n\none\ntwo\n\n```ts\nconst a = 1\n```\n\n| a |\n|---|\n| 1 |')
    expect(root.querySelector('h2 strong')!.textContent).toBe('b')
    expect(root.querySelector('p br')).not.toBeNull()
    expect(root.querySelector('pre code.language-ts .tok-keyword')!.textContent).toBe('const')
    expect(root.querySelector('.table-scroll table')).not.toBeNull()
  })
})
