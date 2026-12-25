import { readFileSync, renameSync } from 'node:fs'

/** Call it before `file` is replaced, and not while another one can write it: a text that cannot be read goes to a file beside
 * it, and is not lost. A lost setting must not stop the page, so this is no error. */
export function setAsideIfDamaged(file: string): void {
  try {
    JSON.parse(readFileSync(file, 'utf-8'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
    if (!(err instanceof SyntaxError)) throw err
    const aside = `${file}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`
    renameSync(file, aside)
    console.warn(`[store] ${file} was damaged and starts empty. The old text is in ${aside}`)
  }
}
