import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { SKINS } from '.'

type Tokens = Record<string, string>
const block = (css: string, selector: string): Tokens => {
  const start = css.indexOf(`${selector} {`)
  return Object.fromEntries([...css.slice(start, css.indexOf('\n}', start)).matchAll(/--sol-([\w-]+): +([^;]+);/g)].map(m => [m[1], m[2]]))
}
const channels = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
const luminance = (color: number[]) => {
  const [r, g, b] = color.map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: number[], b: number[]) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high + 0.05) / (low + 0.05)
}

const ACCENTS = ['yellow', 'orange', 'red', 'magenta', 'violet', 'blue', 'cyan', 'green']
const ANSI = ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'ansi-black', 'ansi-white', 'ansi-bright-black', 'ansi-bright-red', 'ansi-bright-green', 'ansi-bright-yellow', 'ansi-bright-blue', 'ansi-bright-magenta', 'ansi-bright-cyan', 'ansi-bright-white']

const cases = SKINS.flatMap(({ id, light, dark }) => {
  const css = readFileSync(`src/skins/${id}/skin.css`, 'utf8')
  const root = `:root[data-skin="${id}"]`
  return [{ name: `${id} light`, sample: light, tokens: block(css, root) }, { name: `${id} dark`, sample: dark, tokens: block(css, `${root}[data-theme="dark"]`) }]
})
const solarized = (() => {
  const css = readFileSync('src/index.css', 'utf8')
  const palette = block(css.slice(css.indexOf('/* Solarized Light palette */')), ':root')
  return [...Object.keys(palette), 'warning', 'bubble-bg', 'on-fill', 'on-badge', 'on-match', 'tint-green', 'tint-red', 'tint-blue', 'tint-yellow']
})()

it('lists each theme under the name of its folder', () => {
  const folders = readdirSync('src/skins', { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name)
  expect(SKINS.map(s => s.id).sort()).toEqual(folders.sort())
})

it.each(cases)('$name sets each color of the palette', ({ sample, tokens }) => {
  expect(sample).toEqual(['editor-bg', 'bg', 'text', 'accent'].map(name => tokens[name]))
  expect(solarized.filter(name => !(name in tokens))).toEqual([])
})

it.each(SKINS)('$id has a dark value for each of its light colors', ({ id }) => {
  const [light, dark] = cases.filter(c => c.name.startsWith(`${id} `)).map(c => Object.keys(c.tokens))
  expect(light.filter(name => !dark.includes(name))).toEqual([])
})

it.each(cases)('$name is readable', ({ tokens }) => {
  const color = (name: string) => channels(tokens[name])
  const low: string[] = []
  const check = (name: string, back: number[], where: string, floor: number) => {
    const ratio = contrast(color(name), back)
    if (ratio < floor) low.push(`${name} on ${where}: ${ratio.toFixed(2)}`)
  }
  for (const surface of ['editor-bg', 'bg']) {
    const selected = color(surface).map((v, i) => v * 0.83 + color('blue')[i] * 0.17)
    for (const [back, where] of [[color(surface), surface], [selected, `a selected row on ${surface}`]] as const) {
      for (const name of ['text-dark', 'text']) check(name, back, where, 4)
      for (const name of ['text-dim', 'text-faint', ...ACCENTS]) check(name, back, where, 3)
    }
  }
  check('editor-fg', color('editor-bg'), 'editor-bg', 4.5)
  for (const match of ['search-match-bg', 'list-active-bg']) {
    check('editor-fg', color(match), match, 4)
    for (const name of ACCENTS) check(name, color(match), match, 2.5)
  }
  for (const name of ['code-fg', 'syntax-comment', ...ACCENTS]) check(name, color('code-bg'), 'code-bg', 3)
  for (const name of ANSI) check(name, color('editor-bg'), 'the terminal', 3)
  check('base3', color('accent'), 'accent', 3.5)
  for (const surface of ['editor-bg', 'bg']) {
    check('muted', color(surface), surface, 3)
    check('on-match', color(surface).map((v, i) => v * 0.81 + color('yellow')[i] * 0.19), `a search hit on ${surface}`, 4)
  }
  for (const name of ACCENTS) for (const text of ['on-fill', 'on-badge']) check(text, color(name), name, 3)
  expect(low).toEqual([])
})

it('Solarized shows a search hit that can be read, on both sides', () => {
  const css = readFileSync('src/index.css', 'utf8')
  const light = block(css.slice(css.indexOf('/* Solarized Light palette */')), ':root')
  const dark = block(css.slice(css.indexOf('/* Palette (same Solarized 16') - 40), '[data-theme="dark"]')
  const onMatch = [...css.matchAll(/--sol-on-match: var\(--sol-([\w-]+)\);/g)].map(m => m[1])
  expect(onMatch).toHaveLength(2)
  for (const [i, tokens] of [light, dark].entries()) {
    const back = channels(tokens.bg).map((v, c) => v * 0.81 + channels(tokens.yellow)[c] * 0.19)
    expect(contrast(channels(tokens[onMatch[i]]), back)).toBeGreaterThan(4)
  }
})

it('names a Chinese font after the generic one in each font list', () => {
  const files = ['index.html', 'src/index.css', ...SKINS.map(({ id }) => `src/skins/${id}/skin.css`)]
  const lists = files.flatMap(file => [...readFileSync(file, 'utf8').matchAll(/--font-(?:ui|mono)(?:: |', ")([^;"]+)/g)].map(m => m[1]))
  expect(lists).toHaveLength(3 + SKINS.length)
  for (const list of lists) expect(list).toMatch(/, (sans-serif|monospace), var\(--font-cjk\)$/)
})
