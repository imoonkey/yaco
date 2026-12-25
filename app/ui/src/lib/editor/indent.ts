import { countColumn } from '@codemirror/state'

const LINES = 2000

/** One step of the indentation that the file has already, or that its kind needs. */
export function indentOf(text: string, filePath: string): string {
  let tabs = 0
  const steps = new Map<number, number>()
  let before = 0
  for (const line of text.split('\n', LINES)) {
    if (!line.trim()) continue
    if (line[0] === '\t') { tabs++; continue }
    const width = countColumn(line, 1, line.length - line.trimStart().length)
    const step = width - before
    before = width
    if (step === 2 || step === 4 || step === 8) steps.set(step, (steps.get(step) ?? 0) + 1)
  }
  const [step, count] = [...steps].sort((a, b) => b[1] - a[1])[0] ?? [0, 0]
  if (tabs > count) return '\t'
  if (step) return ' '.repeat(step)
  if (/(^|\/)(GNUm|M|m)akefile$|\.(mk|go)$/.test(filePath)) return '\t'
  return filePath.endsWith('.py') ? '    ' : '  '
}
