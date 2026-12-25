import { expect, it } from 'vitest'
import { chatMarkdown } from '../../chat/chatMarkdown'
import { renderMarkdown } from '../../workspace/markdown'
import { foldWidth } from '../cjk'

const chat = chatMarkdown(undefined)

it.each([
  ['看https://a.test/b，然后', 'https://a.test/b'],
  ['见 https://a.test/b?q=1。下一句', 'https://a.test/b?q=1'],
  ['（https://a.test/x）后面', 'https://a.test/x'],
  ['见 www.a.test、好', 'http://www.a.test'],
  ['见 https://a.test/文档/一.md，好', 'https://a.test/文档/一.md'],
])('the address in %j ends before the CJK mark', (text, href) => {
  for (const html of [chat(text), renderMarkdown(text)]) expect(decodeURI(/<a href="([^"]*)"/.exec(html)![1]!)).toBe(href)
})

it.each([
  ['**重要（注意）**后面', '<strong>重要（注意）</strong>后面'],
  ['**“a”**和**“b”**', '<strong>“a”</strong>和<strong>“b”</strong>'],
  ['使用**`code`**来', '使用<strong><code>code</code></strong>来'],
  ['前**"引用"**后', '前<strong>&quot;引用&quot;</strong>后'],
  ['~~删除。~~后面', '<del>删除。</del>后面'],
])('%j is marked in the chat and in the preview', (text, html) => {
  expect(chat(text)).toContain(html)
  expect(renderMarkdown(text)).toContain(html)
})

it.each(['f(**(a), **b)', 'x**(2)**y'])('leaves %j', (text) => {
  for (const html of [chat(text), renderMarkdown(text)]) expect(html).not.toMatch(/<strong>|<em>/)
})

it('folds each full-width character at its place, but no operator of the file search', () => {
  expect(foldWidth('ＡＢｃ（１）：，　。！中')).toBe('ABc(1):, 。！中')
})
