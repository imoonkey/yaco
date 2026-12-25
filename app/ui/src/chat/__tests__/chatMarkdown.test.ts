// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { chatMarkdown } from '../chatMarkdown'

const PLACE = { root: '/r/app', folder: '/r/app' }

function render(text: string, place: typeof PLACE | null = PLACE, folder?: string | null): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = chatMarkdown(place ?? undefined, folder)(text)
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
    for (const own of root.querySelectorAll(':is([data-copy], [data-wrap]) > svg')) own.remove()
    expect(root.querySelector('img, script, iframe, svg, style')).toBeNull()
    for (const element of root.querySelectorAll('*')) {
      expect(element.getAttributeNames().filter(name => name.startsWith('on'))).toEqual([])
    }
  })

  it('shows a tag as text', () => {
    expect(render(`see ${PAYLOAD}`).textContent).toContain(PAYLOAD)
  })

  it.each(['javascript:alert(1)', 'JaVaScript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', '../other/app.ts', '/etc/passwd.txt', '//evil.test', ' javascript:alert(1)'])(
    'does not link %j, and shows where it goes', (href) => {
      const root = render(`[label](<${href}>)`)
      expect(root.querySelector('a')).toBeNull()
      expect(root.textContent!.trim()).toBe(`label (${href})`)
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
  it('marks the cells of a table that hold a text, also a Chinese one', () => {
    const root = render('| Name | Notes |\n|---|---|\n| median | sorts a copy of the input first |\n| 中位数 | 先复制输入再排序不改变原来的列表 |\n| link | [#12](https://github.com/a/b/pull/12) &amp; more |')
    expect([...root.querySelectorAll('.chat-long-cell')].map(cell => cell.textContent)).toEqual(['sorts a copy of the input first', '先复制输入再排序不改变原来的列表'])
  })
})

describe('file paths', () => {
  const files = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[data-path]')].map(a => [a.textContent, a.dataset.path, a.dataset.line])

  it('makes a control of inline code and of a link that name a file of the folder', () => {
    expect(files(render('See `src/a.ts:12` and [the test](src/%E9%A1%B5.test.ts#L3), not `npm test`.'))).toEqual([
      ['src/a.ts:12', 'src/a.ts', '12'],
      ['the test', 'src/页.test.ts', '3'],
    ])
  })
  it('makes none without a folder, in a code block, or in a link to a page', () => {
    expect(files(render('`src/a.ts`', null))).toEqual([])
    expect(files(render('```\nsrc/a.ts\n```'))).toEqual([])
    const linked = render('[`src/a.ts`](https://a.test)')
    expect(files(linked)).toEqual([])
    expect(linked.querySelectorAll('a')).toHaveLength(1)
  })
  it('has one control for code in the label of a path link', () => {
    expect(files(render('[`a.ts`](src/a.ts) `b.ts`'))).toEqual([['a.ts', 'src/a.ts', undefined], ['b.ts', 'b.ts', undefined]])
  })
  it('has the folder where the agent wrote it, and a path is relative to that', () => {
    const control = (folder?: string) => render('`../a.ts`', PLACE, folder).querySelector<HTMLElement>('[data-path]')?.dataset.folder
    expect(control('docs/x')).toBe('/r/app/docs/x')
    expect(control()).toBeUndefined() // Outside of the checkout.
    const unknown = render('`a.ts`', PLACE, null).querySelector<HTMLElement>('[data-path]')!
    expect(unknown.dataset.folder).toBeUndefined()
  })
  it('escapes a path', () => {
    const root = render('[x](<src/a&copy.ts>) [y](src/"onmouseover=x.ts)')
    expect(root.querySelector<HTMLElement>('[data-path]')!.dataset.path).toBe('src/a&copy.ts')
    expect(root.querySelector('[onmouseover]')).toBeNull()
  })
  it('escapes the folder', () => {
    const root = render('`a.ts`', PLACE, 'x" onmouseover="y&amp;')
    expect(root.querySelector<HTMLElement>('[data-path]')!.dataset.folder).toBe('/r/app/x" onmouseover="y&amp;')
    expect(root.querySelector('[onmouseover]')).toBeNull()
  })
})

it('reads a text with many marks in time that grows with its length', () => {
  const time = (n: number) => {
    const text = 'a *b* '.repeat(n)
    const start = performance.now()
    chatMarkdown(PLACE)(text)
    return performance.now() - start
  }
  time(4000)
  // Eight times the text. The slack is for a busy machine; a scan of the rest at each
  // mark takes about 64 times as long.
  expect(time(32_000)).toBeLessThan(Math.max(time(4000), time(4000)) * 30)
})

describe('bold next to CJK punctuation', () => {
  it.each([
    ['**重要（注意）**后面', '重要（注意）'],
    ['**“引用”**的内容', '“引用”'],
    ['**完成。**下一步', '完成。'],
    ['前面**“引用”**后面', '“引用”'],
    ['**用 `a**b` 吧。**好', '用 a**b 吧。'],
  ])('%j', (text, bold) => {
    const root = render(text)
    expect(root.querySelector('strong')!.textContent).toBe(bold)
    expect(root.textContent!.trim()).toBe(text.replace(/^(.*?)\*\*(.*)\*\*(.*)$/, '$1$2$3').replaceAll('`', ''))
  })
  it.each(['2 ** 3 ** 4', 'a ** b。** c', '**没有结束。', '\\*\\*完成。\\*\\*下一步'])('leaves %j', (text) => {
    expect(render(text).querySelector('strong')).toBeNull()
  })
  it('keeps marks inside', () => {
    expect(render('**先看 *这里*。**再说').querySelector('strong em')!.textContent).toBe('这里')
  })
})

it('puts a copy control on a code block, whose text is the source', () => {
  const root = render('```ts\nconst a = "<b>"\n\nrun(a)\n```')
  const control = root.querySelector('[data-copy]')!
  expect(control.getAttribute('aria-label')).toBe('Copy code')
  expect(control.parentElement!.querySelector('code')!.textContent).toBe('const a = "<b>"\n\nrun(a)')
})

it('colors the lines of a diff block, and its text stays the source', () => {
  const text = '--- a/x\n+++ b/x\n@@ -1 +1 @@\n same\n-<b>\n+new\n\n+last'
  const code = render(`\`\`\`diff\n${text}\n\`\`\``).querySelector('code')!
  expect([...code.children].map(line => line.getAttribute('data-line'))).toEqual(['heading', 'heading', 'hunk', 'context', 'removed', 'added', 'heading', 'added'])
  expect(code.textContent).toBe(text)
})

it('a removed line that starts with two hyphens is no head of a file', () => {
  const kinds = (text: string) => [...render(`\`\`\`diff\n${text}\n\`\`\``).querySelectorAll('code > span')].map(line => line.getAttribute('data-line'))
  expect(kinds('--- a comment\n+x')).toEqual(['removed', 'added'])
  expect(kinds('@@ -1 +1 @@\n+++ y\n--- a/b\n+++ b/b')).toEqual(['hunk', 'added', 'heading', 'heading'])
})
