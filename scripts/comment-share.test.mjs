// Run: node --test scripts/comment-share.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { count, fingerprint } from './comment-share.mjs'

const BASE = `#!/usr/bin/env node
/// <reference types="vite/client" />
// @vitest-environment jsdom
/** What it does. */
// a note
export const a = (b: number): string => {
  const url = 'http://x' // tail
  // eslint-disable-next-line no-console -- a reason
  console.log(url, /\\/\\*/, \`// \${b /* in */}\`)
  const c = /* @__PURE__ */ make(import(/* @vite-ignore */ url))
  return c // ok
}
type T = {
  /** the name */
  name?: string
}
export const V = () => (
  <div title="a">
    {/* a note */}
    // text
    <b>x</b>
    {url}
  </div>
)
`
const same = (after, before = BASE, name = 'a.tsx') =>
  assert.deepEqual(fingerprint(name, after), fingerprint(name, before))
const different = (after, before = BASE, name = 'a.tsx') =>
  assert.notDeepEqual(fingerprint(name, after), fingerprint(name, before))
const change = (from, to) => {
  assert.ok(BASE.includes(from), from)
  return BASE.replace(from, to)
}

test('a deleted or changed comment gives the same code', () => {
  for (const comment of ['/** What it does. */\n', '// a note\n', ' // tail', ' /* in */', '  /** the name */\n', '    {/* a note */}\n', ' // ok', ' -- a reason']) {
    same(change(comment, ''))
  }
  same(change('{/* a note */}', '{/* other */}'))
})

test('each change of the code is found', () => {
  for (const [from, to] of [
    ['const url', 'let url'],
    ['http://x', 'http://y'],
    ['b: number', 'b: string'],
    ['name?:', 'name:'],
    ['`// ', '`/ '],
    ['    // text\n', ''],
    ['title="a"', 'title="b"'],
    ['return c // ok', 'return // ok\n  c'],
    ['return c // ok', '// return c'],
    ['    {url}\n', '    {/* url */}\n'],
    ['</b>\n    {url}', '</b> {url}'],
  ]) {
    different(change(from, to))
  }
})

test('a comment that keeps two JSX texts apart is part of the code', () => {
  different('<p>a b</p>', '<p>a{/* c */} b</p>'.replace(' b', '\n b'))
})

test('each lost or moved directive is found', () => {
  for (const line of ['#!/usr/bin/env node\n', '/// <reference types="vite/client" />\n', '// @vitest-environment jsdom\n', '  // eslint-disable-next-line no-console -- a reason\n', '/* @__PURE__ */ ', '/* @vite-ignore */ ']) {
    different(change(line, ''))
  }
  different(change('no-console', 'no-alert'))
  different('// @ts-expect-error x\na()\nb()', 'a()\n// @ts-expect-error x\nb()')
})

test('CSS', () => {
  const css = 'a { content: "/* x */"; } /* y */\nb { color: red }'
  same(css.replace('/* y */', ''), css, 'a.css')
  different(css.replace('/* x */', ''), css, 'a.css')
  different(css.replace('red', 'blue'), css, 'a.css')
})

test('only a line that holds nothing but a comment counts', () => {
  assert.deepEqual(count('a.tsx', BASE), { total: 24, comment: 7 })
})
