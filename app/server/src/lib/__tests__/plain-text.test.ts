import { describe, expect, it } from 'vitest'
import { clampText, clampWidth, shortNames, speakable, withoutMarkdown } from '../plain-text'

describe('withoutMarkdown', () => {
  // A notice is one line: the CLI joins the lines of the answer.
  it.each([
    ['## Result The build is **green**.', 'Result The build is green.'],
    ['Done. ### Next steps - run `npm test` - push', 'Done. Next steps - run npm test - push'],
    ['**`parse()` is fixed** and __init__ stays', 'parse() is fixed and __init__ stays'],
    ['See [the log](https://example.com/a_(b)?x=1) and ![a picture](/tmp/a.png).', 'See the log and a picture.'],
    ['See [`send.ts`](app/send.ts "the file") now', 'See send.ts now'],
    ['See [the review]( /tmp/r.md) and [that]( /tmp/s.md ).', 'See the review and that.'],
    ['Use ``a `b` c`` here', 'Use a `b` c here'],
    ['**状态：**12 个，v2**好**了', '状态：12 个，v2好了'],
    ['**修**a，**好** b', '修a，好 b'],
    ['Numbers: | Command | Time | |---|:---:| | `send` | 163 | | list | 90 | Good.', 'Numbers: Command Time send 163 list 90 Good.'],
    ['Run ```bash npm ci ``` first', 'Run npm ci first'],
    ['**修好了** `登录`页面 🎉', '修好了 登录页面 🎉'],
  ])('%s', (text, plain) => expect(withoutMarkdown(text)).toBe(plain))

  it.each([
    'Changed `src/**/*.ts` and `test/**/*.ts`|Changed src/**/*.ts and test/**/*.ts',
    'The pattern is `**kw` or `[a](b)` or `# x`|The pattern is **kw or [a](b) or # x',
    'x**2 + y**2, src/**/a and test/**/b|x**2 + y**2, src/**/a and test/**/b',
    '``# Tasks Each `a/` folder has|``# Tasks Each a/ folder has',
    'C# 12, issue #5, 2 ** 3 ** 4, a[0] (1)|C# 12, issue #5, 2 ** 3 ** 4, a[0] (1)',
  ].map(row => row.split('|')))('leaves what is no mark: %s', (text, plain) => expect(withoutMarkdown(text)).toBe(plain))

  it('leaves a pipe outside a table', () => {
    expect(withoutMarkdown('cat a | grep b')).toBe('cat a | grep b')
  })

  it('is quick on a long answer with marks that do not end', () => {
    const start = process.cpuUsage()
    for (const mark of ['**a ', '`a ', '[a](', '| a ', '|--- ', '# ']) withoutMarkdown(mark.repeat(700))
    expect(process.cpuUsage(start).user / 1000).toBeLessThan(200)
  })
})

describe('shortNames', () => {
  it.each([
    ['See https://example.com/boats/list?id=4, then go', 'See example.com, then go'],
    ['详情：https://example.com/a/b。完成', '详情：example.com。完成'],
    ['[the log](https://example.com/a) in src/lib/boat-list.ts:12', '[the log](example.com) in boat-list.ts:12'],
    ['/tmp/a/b.png, ~/notes/c.md and ./d.ts', 'b.png, c.md and d.ts'],
    ['页面 https://example.com/pr/12！测试失败了，请看', '页面 example.com！测试失败了，请看'],
    ['请看https://example.com/a、两个测试失败', '请看example.com、两个测试失败'],
    ['https://example.com/a的页面显示错误，完成', 'example.com的页面显示错误，完成'],
    ['打开 https://example.com。运行/verify然后检查', '打开 example.com。运行/verify然后检查'],
    ['Open https://example.com/a. It is at http://localhost:3000/b?c=1!', 'Open example.com. It is at localhost:3000!'],
    ['https://me:secret@example.com/a and https://example.com/a|FAILED| ok', 'example.com and example.com|FAILED| ok'],
    ['latency 1.2/3.4 s, passed 10/12.5', 'latency 1.2/3.4 s, passed 10/12.5'],
    ['read and/or write, 3/4 of src/lib, v1.2/v1', 'read and/or write, 3/4 of src/lib, v1.2/v1'],
  ])('%s', (text, short) => expect(shortNames(text)).toBe(short))
})

describe('speakable', () => {
  it.each([
    ['Done. **Two** boats. ```sh paint --all ``` Good.', 'Done. Two boats. Good.'],
    ['Boats: | Name | Color | |---|---| | Anna | blue |', 'Boats:, Name, Color, Anna, blue,'],
    ['Done. ```js const s = `a${b}` ``` Two tests failed. Deploy it?', 'Done. Two tests failed. Deploy it?'],
    ['The start … rest of code ``` All good. Deploy it?', 'The start … rest of code All good. Deploy it?'],
    ['Open `https://x.com/a` then run `npm test` now', 'Open x.com then run npm test now'],
    ['see **https://x.com/a** and **b**', 'see x.com and b'],
    ['Crashed (exit 1)', 'Crashed (exit 1)'],
    ['cat a | grep b', 'cat a | grep b'],
  ])('%s', (text, spoken) => expect(speakable(text)).toBe(spoken))

  it('is quick on a long text with marks that do not end', () => {
    const start = performance.now()
    for (const mark of ['```', '| ', ' ', 'a/', 'a.', 'https://', 'a-']) speakable(mark.repeat(1200))
    expect(performance.now() - start).toBeLessThan(200)
  })
})

describe('clampText', () => {
  it('cuts at whole characters', () => {
    expect(clampText('修'.repeat(5), 5)).toBe('修修修修修')
    expect(clampText('修'.repeat(6), 5)).toBe('修修修修…')
    expect(clampText('🎉'.repeat(6), 5)).toBe('🎉🎉🎉🎉…')
  })
})

it('drops the marks of emphasis, and keeps globs, products and names', () => {
  expect(withoutMarkdown('The *first* run, *all of it*.')).toBe('The first run, all of it.')
  for (const text of ['Checked *test*.ts files', 'ls *.ts *.js', 'src/*/a and b/*/c', '2 * 3 * 4', 'a*b*c', '__init__ and snake_case_name']) expect(withoutMarkdown(text)).toBe(text)
})

describe('clampWidth', () => {
  it.each([
    ['a'.repeat(10), 'a'.repeat(10)],
    ['a'.repeat(11), 'aaaaaaaaa…'],
    ['修'.repeat(5), '修修修修修'],
    ['修'.repeat(6), '修修修修…'],
    ['fix 修好登录页面', 'fix 修好…'],
    ['🎉'.repeat(6), '🎉🎉🎉🎉…'],
  ])('%s', (text, cut) => expect(clampWidth(text, 10)).toBe(cut))
})
