import { describe, expect, it } from 'vitest'
import { clampText, withoutMarkdown } from '../plain-text'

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

describe('clampText', () => {
  it('cuts at whole characters', () => {
    expect(clampText('修'.repeat(5), 5)).toBe('修修修修修')
    expect(clampText('修'.repeat(6), 5)).toBe('修修修修…')
    expect(clampText('🎉'.repeat(6), 5)).toBe('🎉🎉🎉🎉…')
  })
})
