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
  ['https://a.test/佐々木', 'https://a.test/佐々木'],
  ['**[文](https://a.test/**/b)**', 'https://a.test/**/b'],
])('the address in %j ends before the CJK mark', (text, href) => {
  for (const html of [chat(text), renderMarkdown(text)]) expect(decodeURI(/<a href="([^"]*)"/.exec(html)![1]!)).toBe(href)
})

it.each([
  ['**重要（注意）**后面', '<strong>重要（注意）</strong>后面'],
  ['**“a”**和**“b”**', '<strong>“a”</strong>和<strong>“b”</strong>'],
  ['使用**`code`**来', '使用<strong><code>code</code></strong>来'],
  ['前**"引用"**后', '前<strong>&quot;引用&quot;</strong>后'],
  ['**中文 ``x!**y`` 末。**后', '<strong>中文 <code>x!**y</code> 末。</strong>后'],
  ['**先看 *这里*。**再说', '<strong>先看 <em>这里</em>。</strong>再说'],
  ['~~删除。~~后面', '<del>删除。</del>后面'],
])('%j is marked in the chat and in the preview', (text, html) => {
  expect(chat(text)).toContain(html)
  expect(renderMarkdown(text)).toContain(html)
})

it.each(['f(**(a), **b)', 'x**(2)**y', 'src/**/中文/**文件.md', '看**/甲.ts、**/乙.js', '**完成。 **后', '**没有`结束。**`'])('leaves %j', (text) => {
  for (const html of [chat(text), renderMarkdown(text)]) expect(html).not.toMatch(/<strong>|<em>/)
})

it('folds each full-width character at its place, but no operator of the file search', () => {
  expect(foldWidth('ＡＢｃ（１）：，　。！中')).toBe('ABc(1):, 。！中')
})

it('reads a long text without a mark in linear time', () => {
  const ms = (text: string) => { const from = performance.now(); chat(text); return performance.now() - from }
  for (const text of ['中\n', '](中 ']) expect(ms(text.repeat(40_000))).toBeLessThan(1500)
})
