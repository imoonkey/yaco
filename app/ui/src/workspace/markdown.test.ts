import { describe, it, expect } from 'vitest'
import { extractFrontmatter, renderMarkdown, resolveRelativePath } from './markdown'

describe('extractFrontmatter', () => {
  it('matches a leading --- fence and reports its line span', () => {
    const fm = extractFrontmatter('---\nname: align\n---\n\n# Body\n')
    expect(fm).not.toBeNull()
    expect(fm!.yaml).toBe('name: align')
    expect(fm!.endLine).toBe(3)
  })

  it('accepts a ... closing fence', () => {
    expect(extractFrontmatter('---\nname: x\n...\n')).not.toBeNull()
  })

  it('ignores fences that do not start at line 1', () => {
    expect(extractFrontmatter('# Title\n\n---\nname: x\n---\n')).toBeNull()
  })

  it('ignores a lone --- with no closing fence', () => {
    expect(extractFrontmatter('---\nnot frontmatter\n')).toBeNull()
  })
})

describe('renderMarkdown frontmatter', () => {
  const content = [
    '---',
    'name: align',
    'description: Align the design between Codex and Claude.',
    'metadata:',
    '  yaco-dependent: "true"',
    '---',
    '',
    '# Align',
    '',
    'Body text.',
    '',
  ].join('\n')

  it('renders frontmatter as a metadata table, not headings', () => {
    const html = renderMarkdown(content)
    expect(html).toContain('class="markdown-frontmatter"')
    // The closing --- must not become a setext heading over the YAML keys.
    expect(html).not.toContain('name: align</h')
    expect(html).not.toMatch(/<h[12][^>]*>name/)
  })

  it('nests mapped values as a sub-table', () => {
    const html = renderMarkdown(content)
    expect(html).toContain('<td>metadata</td>')
    expect(html).toContain('<td>yaco-dependent</td>')
    expect(html).toContain('<td>true</td>')
  })

  it('strips quotes from scalar values', () => {
    const html = renderMarkdown(content)
    expect(html).not.toContain('"true"')
  })

  it('preserves the real body heading after the frontmatter', () => {
    const html = renderMarkdown(content)
    expect(html).toContain('<h1 id="align">Align</h1>')
  })

  it('keeps body line numbers aligned past the frontmatter for scroll sync', () => {
    const html = renderMarkdown(content)
    // # Align sits on source line 8 (6 frontmatter lines + 1 blank).
    expect(html).toMatch(/data-source-line-start="8"[^>]*>\s*<h1/)
  })

  it('renders inline flow lists as comma-joined values', () => {
    const html = renderMarkdown('---\ntags: [a, b, c]\n---\n\nbody\n')
    expect(html).toContain('<td>tags</td><td>a, b, c</td>')
  })

  it('leaves documents without frontmatter untouched', () => {
    const html = renderMarkdown('# Hello\n\nWorld\n')
    expect(html).not.toContain('markdown-frontmatter')
    expect(html).toContain('<h1 id="hello">Hello</h1>')
  })
})

describe('renderMarkdown discuss blocks', () => {
  it('tags a Q-marked blockquote with discuss-q', () => {
    const html = renderMarkdown('> **Q1** a question\n')
    expect(html).toContain('class="discuss-q"')
  })

  it('tags a nested A-marked reply with discuss-a alongside its question', () => {
    const html = renderMarkdown('> **Q1** q\n>\n>> **A1** an answer\n')
    expect(html).toContain('class="discuss-q"')
    expect(html).toContain('class="discuss-a"')
  })

  it('flags a <mark>-led answer (newest round) with discuss-new', () => {
    const html = renderMarkdown('> **Q1** q\n>\n>> <mark>**A1**</mark> latest\n')
    expect(html).toContain('class="discuss-a discuss-new"')
    expect(html).toContain('<mark>')
  })

  it('matches decimal follow-up markers', () => {
    const html = renderMarkdown('> **Q2.1** follow-up\n')
    expect(html).toContain('class="discuss-q"')
  })

  it('leaves a plain blockquote unclassed', () => {
    const html = renderMarkdown('> just a normal quote\n')
    expect(html).toContain('<blockquote>')
    expect(html).not.toContain('discuss-')
  })
})

it('a relative link names the file, also with spaces, CJK or a sign of its own', () => {
  expect(resolveRelativePath('doc/a.md', '%E8%AE%BE%E8%AE%A1.md#x')).toBe('doc/设计.md')
  expect(resolveRelativePath('doc/a.md', '../my%20file.md')).toBe('my file.md')
  expect(resolveRelativePath('doc/a.md', '100%.md')).toBe('doc/100%.md')
})

describe('renderMarkdown text', () => {
  it('draws the marks in a heading, and gives it an id in any script', () => {
    expect(renderMarkdown('## The `foo` **bar**\n')).toContain('<h2 id="the-foo-bar">The <code>foo</code> <strong>bar</strong></h2>')
    expect(renderMarkdown('## 设计 方案\n')).toContain('id="设计-方案"')
  })

  it('knows a link that is defined in another block, and draws a line break', () => {
    const html = renderMarkdown('one\ntwo [x][ref]\n\n[ref]: https://a.test/b\n')
    expect(html).toContain('one<br>two <a href="https://a.test/b">x</a>')
    expect(html.match(/markdown-block/g)).toHaveLength(1)
  })

  it('counts the lines of a CRLF file', () => {
    expect(renderMarkdown('a\r\nb\r\nc\r\n\r\nlast\r\n')).toContain('data-source-line-start="5"')
  })

  it('keeps the keys beside a list with the indent of its key', () => {
    const html = renderMarkdown('---\ntitle: T\ntags:\n- a\n-\n- b\nowner: me\n---\n')
    expect(html).toContain('<td>title</td><td>T</td>')
    expect(html).toContain('<td>tags</td><td>a, , b</td>')
    expect(html).toContain('<td>owner</td><td>me</td>')
  })
})
