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

it.each([
  ['many stars in a name', `${'*a'.repeat(8)}b`, 'a'.repeat(60)],
  ['many folders with any depth', `${'a/**/'.repeat(4)}b`, Array(200).fill('a').join('/')],
])('answers soon for %s', async (name, rule, path) => {
  const ignored = (await ignoreOf(name, `${rule}\n*.log\n`))!
  const start = performance.now()
  expect(ignored.ignores(path)).toBe(false)
  expect(performance.now() - start).toBeLessThan(1_000)
  expect(ignored.ignores('x.log')).toBe(true)
})

it('keeps the usual rules with stars, also for a deep path', async () => {
  const ignored = (await ignoreOf('usual', '**/qa/**/*.json\n*.test.*\nout/\n'))!
  expect(['a/qa/b/c.json', 'x.test.ts', 'a/qa/c.ts'].map(path => ignored.ignores(path))).toEqual([true, true, false])
  const deep = Array(100).fill('d').join('/')
  expect([`out/${deep}/x`, `src/${deep}/x`].map(path => ignored.ignores(path))).toEqual([true, false])
})

it('reads no device and no huge file', async () => {
  const dir = join(root, 'device')
  mkdirSync(dir)
  symlinkSync('/dev/null', join(dir, '.gitignore'))
  expect(await getProjectGitignore(dir)).toBeNull()
  expect(await ignoreOf('huge', '# x\n'.repeat(100_000))).toBeNull()
})
