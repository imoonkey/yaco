import { expect, it } from 'vitest'
import { indentOf } from '../indent'

it.each([
  ['tabs', 'func main() {\n\tprintln()\n}\n', 'a.ts', '\t'],
  ['four spaces', 'def f():\n    if x:\n        pass\n', 'a.ts', '    '],
  ['two spaces', 'a:\n  b:\n    c: 1\n  d: 2\n', 'a.py', '  '],
  ['two spaces and long comments', 'a {\n  b {\n    /**\n     * c\n     */\n  }\n}\n', 'a.css', '  '],
  ['a new Makefile', '', 'sub/Makefile', '\t'],
  ['a new Python file', '', 'a.py', '    '],
  ['a file without an indentation', 'one\ntwo\n', 'a.md', '  '],
])('%s', (_, text, path, unit) => {
  expect(indentOf(text, path)).toBe(unit)
})
