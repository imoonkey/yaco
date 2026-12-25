import { afterAll, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
