import { afterAll, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { getProjectGitignore } from '../gitignore'

const root = mkdtempSync(join(tmpdir(), 'yaco-gitignore-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function heapUsed(): number {
  setFlagsFromString('--expose-gc')
  runInNewContext('gc')()
  return process.memoryUsage().heapUsed
}

it('does not keep a result for each path that it ever tested', async () => {
  writeFileSync(join(root, '.gitignore'), 'dist/\n*.log\n')
  const ignored = (await getProjectGitignore(root))!
  const before = heapUsed()
  for (let i = 0; i < 100_000; i++) ignored.ignores(`src/app.ts.tmp.${i}`)
  expect(heapUsed() - before).toBeLessThan(5_000_000)
  expect(['dist/', 'dist/a.js', 'src/x.log', 'src/app.ts'].map(path => ignored.ignores(path))).toEqual([true, true, true, false])
})

function ignoreOf(name: string, content: string) {
  const dir = join(root, name)
  mkdirSync(dir)
  writeFileSync(join(dir, '.gitignore'), content)
  return getProjectGitignore(dir)
}

const deep = (depth: number, name: string) => Array(depth).fill(name).join('/')

// Without the limits, some of these do not end.
it.each([
  ['many stars in a name', `${'*a'.repeat(8)}b`, 'a'.repeat(60)],
  ['many folders with any depth', `${'a/**/'.repeat(4)}b`, deep(200, 'a')],
  ['many cheap rules', Array.from({ length: 3_400 }, (_, i) => `*a*${i}z`).join('\n'), deep(18, 'a'.repeat(200))],
  ['many rules for a deep path', Array.from({ length: 2_000 }, (_, i) => `a/**/a/**/${i}`).join('\n'), deep(60, 'a')],
  ['stars in two names', Array.from({ length: 900 }, (_, i) => `*a*/*a*${i}z`).join('\n'), deep(2, 'a'.repeat(250))],
  ['one very long rule', 'a'.repeat(32_000), 'src/app.ts'],
])('answers soon for %s', async (name, rules, path) => {
  const ignored = (await ignoreOf(name, `${rules}\n`))!
  const start = process.cpuUsage()
  expect(ignored.ignores(path)).toBe(false)
  expect(process.cpuUsage(start).user / 1000).toBeLessThan(10_000)
})

it('ignores nothing after rules that are too slow or that cannot be used', async () => {
  const slow = (await ignoreOf('slow', `*.log\n${Array.from({ length: 3_400 }, (_, i) => `*a*${i}z`).join('\n')}\n`))!
  const start = process.cpuUsage()
  for (let i = 0; i < 200; i++) slow.ignores(`${'a'.repeat(200)}${i}`)
  expect(process.cpuUsage(start).user / 1000).toBeLessThan(10_000)
  expect(slow.ignores('x.log')).toBe(false)
})

it('keeps the usual rules with stars, also for a deep path', async () => {
  const ignored = (await ignoreOf('usual', '**/qa/**/*.log.*\n*.test.*\nout/\n*.tmp\n!keep.tmp\n\\*\\*\\*\\*\\*x\n'))!
  const results = ['a/qa/b/c.log.1', 'x.test.ts', 'a/qa/c.ts', 'a.tmp', 'keep.tmp', '*****x'].map(path => ignored.ignores(path))
  expect(results).toEqual([true, true, false, true, false, true])
  expect([`out/${deep(100, 'd')}/x`, `src/${deep(100, 'd')}/x`].map(path => ignored.ignores(path))).toEqual([true, false])
})

it('reads no device and no huge file', async () => {
  const dir = join(root, 'device')
  mkdirSync(dir)
  symlinkSync('/dev/null', join(dir, '.gitignore'))
  expect(await getProjectGitignore(dir)).toBeNull()
  expect(await ignoreOf('huge', '# x\n'.repeat(100_000))).toBeNull()
})
