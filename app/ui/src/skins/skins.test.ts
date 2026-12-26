import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { SKINS } from '.'

type Tokens = Record<string, string>
const block = (css: string, selector: string): Tokens => {
  const start = css.indexOf(`${selector} {`)
  return Object.fromEntries([...css.slice(start, css.indexOf('\n}', start)).matchAll(/--sol-([\w-]+): +([^;]+);/g)].map(m => [m[1], m[2]]))
}
const channels = (hex: string) => {
  if (!/^#[\da-f]{6}$/.test(hex)) throw new Error(`not a color: ${hex}`)
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
}
const mix = (top: number[], share: number, under: number[]) => under.map((v, i) => v * (1 - share) + top[i] * share)
const luminance = (color: number[]) => {
  const [r, g, b] = color.map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: number[], b: number[]) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high + 0.05) / (low + 0.05)
}

/** OKLab of linear RGB. */
const lab = ([r, g, b]: number[]) => {
  const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0514 * b), m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * b), s = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * b)
  return [0.2105 * l + 0.7936 * m - 0.0041 * s, 1.978 * l - 2.4286 * m + 0.4506 * s, 0.0259 * l + 0.7828 * m - 0.8087 * s]
}
const linear = (color: number[]) => color.map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
/** Red-green weakness, complete: Machado 2009, on linear RGB. */
const WEAK_EYES = {
  deutan: [[0.367, 0.861, -0.228], [0.28, 0.673, 0.047], [-0.012, 0.043, 0.969]],
  protan: [[0.152, 1.053, -0.205], [0.115, 0.786, 0.099], [-0.004, -0.048, 1.052]],
}

const ACCENTS = ['yellow', 'orange', 'red', 'magenta', 'violet', 'blue', 'cyan', 'green']
const ANSI = ['red', 'green', 'yellow', 'ansi-blue', 'magenta', 'ansi-cyan', 'ansi-black', 'ansi-white', 'ansi-bright-black', 'ansi-bright-red', 'ansi-bright-green', 'ansi-bright-yellow', 'ansi-bright-blue', 'ansi-bright-magenta', 'ansi-bright-cyan', 'ansi-bright-white']

const cases = SKINS.flatMap(({ id, light, dark }) => {
  const css = readFileSync(`src/skins/${id}/skin.css`, 'utf8')
  const root = `:root[data-skin="${id}"]`
  return [{ name: `${id} light`, sample: light, tokens: block(css, root) }, { name: `${id} dark`, sample: dark, tokens: block(css, `${root}[data-theme="dark"]`) }]
})
const solarized = (() => {
  const css = readFileSync('src/index.css', 'utf8')
  const palette = block(css.slice(css.indexOf('/* Solarized Light palette */')), ':root')
  return [...Object.keys(palette), 'warning', 'bubble-bg', 'on-fill', 'on-badge', 'on-match', 'tint-green', 'tint-red', 'tint-blue', 'tint-yellow', 'tint-orange', 'strong', 'syntax-keyword', 'syntax-operator', 'syntax-string', 'syntax-number', 'syntax-type', 'syntax-name', 'syntax-function', 'syntax-list', 'ansi-blue', 'ansi-cyan']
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
  for (const surface of ['editor-bg', 'bg', 'code-bg']) {
    const selected = mix(color('tint-blue'), 0.2, color(surface))
    for (const name of ['text-dark', 'text', 'editor-fg', 'code-fg']) {
      check(name, color(surface), surface, 7)
      check(name, selected, `a selected row on ${surface}`, 5)
    }
    for (const name of ACCENTS) check(name, color(surface), surface, 4.5)
    check('muted', color(surface), surface, 2.8)
    check('on-match', mix(color('yellow'), 0.19, color(surface)), `a search hit on ${surface}`, 5)
  }
  for (const name of ['text-dim', 'text-faint']) {
    check(name, color('editor-bg'), 'editor-bg', 4.5)
    check(name, color('bg'), 'bg', 4.4)
  }
  for (const name of ['text-dim', 'text-faint', 'orange', 'red', 'cyan', 'blue']) check(name, mix(color('tint-blue'), 0.2, color('bg')), 'a selected session', 4)
  for (const [hit, share] of [['tint-yellow', 0.32], ['tint-orange', 0.55]] as const) {
    for (const surface of ['editor-bg', 'bubble-bg', 'code-bg']) check('text-dark', mix(color(hit), share, color(surface)), `${hit} on ${surface}`, 4.5)
  }
  for (const quota of ['blue', 'yellow', 'orange', 'red']) check(quota, mix(color(quota), 0.16, color('bg')), 'its quota bar', 3.7)
  for (const match of ['search-match-bg', 'list-active-bg']) {
    check('editor-fg', color(match), match, 5)
    for (const name of ACCENTS) check(name, color(match), match, 3)
  }
  check('syntax-comment', color('code-bg'), 'code-bg', 4)
  for (const name of ANSI) check(name, color('editor-bg'), 'the terminal', 3)
  check('base3', color('accent'), 'accent', 4.5)
  for (const name of ACCENTS) for (const text of ['on-fill', 'on-badge']) check(text, color(name), name, 4.5)
  expect(low).toEqual([])
})

it.each(cases)('$name has near-neutral surfaces', ({ tokens }) => {
  const tinted = ['editor-bg', 'bg', 'header-bg', 'sidebar-bg', 'editor-widget-bg', 'tabs-bg', 'input-bg', 'code-bg', 'editor-line-highlight-bg'].filter((name) => {
    const [lightness, a, b] = lab(linear(channels(tokens[name])))
    const isInk = lightness < 0.35 && b < 0 && Math.abs(a) < -b / 4 // Blue ink stays quiet with more chroma than green or purple.
    return Math.hypot(a, b) > (isInk ? 0.04 : 0.013)
  })
  expect(tinted).toEqual([])
})

// Contrast alone does not make a page easy to read: the eye needs steps, and colors that are colors.
it.each(cases)('$name leads the eye: heading, text and side text are apart, accents are no mud, lines are quiet', ({ name, tokens }) => {
  const on = (token: string) => contrast(channels(tokens[token]), channels(tokens['editor-bg']))
  expect(on('text-dark') / on('text')).toBeGreaterThan(1.3)
  expect(on('text') / on('text-faint')).toBeGreaterThan(1.6)
  expect(on('text')).toBeLessThan(11)
  expect(on('border')).toBeLessThan(1.5)
  if (name.endsWith('light')) expect(ACCENTS.filter(accent => on(accent) > 6)).toEqual([])
})

it.each(SKINS)('$id has a text font of the system or that of the default', ({ id }) => {
  const css = readFileSync(`src/skins/${id}/skin.css`, 'utf8')
  expect(css).toMatch(/--font-ui: ('Instrument Sans', )?-apple-system, /)
  expect(css).not.toContain('@font-face')
})

it.each(cases)('$name keeps the states apart, also with red-green weakness', ({ tokens }) => {
  const seen = (name: string, eyes: number[][]) => lab(eyes.map(row => Math.min(1, Math.max(0, row.reduce((sum, v, i) => sum + v * linear(channels(tokens[name]))[i], 0)))))
  const close = Object.entries(WEAK_EYES).flatMap(([kind, eyes]) => ['cyan', 'blue'].flatMap(calm => ['orange', 'red', 'yellow'].map((loud) => {
    const [a, b] = [seen(calm, eyes), seen(loud, eyes)]
    return { pair: `${kind}: ${calm} and ${loud}`, distance: Math.hypot(...a.map((v, i) => v - b[i])) }
  })))
  expect(close.filter(({ distance }) => distance < 0.1)).toEqual([])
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
