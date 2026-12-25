import ignore from 'ignore'
import { readFile, stat } from 'fs/promises'
import { join } from 'path'

/** `ignore` keeps a result for each path that it ever tested, and agents make new temporary names
 * all the time. */
const MAX_TESTS = 10_000

/** A repository can bring any `.gitignore`, and one test runs in the event loop. The regular
 * expressions of `ignore` need time in the power of the number of stars. */
const MAX_BYTES = 256 * 1024
const MAX_DEPTH = 64
const MAX_STARS = 3
const MAX_STARS_IN_NAME = 2

const starsIn = (text: string): number => text.match(/\*+/g)?.length ?? 0

const isCheap = (rule: string): boolean =>
  starsIn(rule) <= MAX_STARS && rule.split('/').every(name => starsIn(name) <= MAX_STARS_IN_NAME)

/** What is below an ignored folder is ignored, so a deep path gets the answer of its parent. */
function atMaxDepth(path: string): string {
  const names = path.split('/')
  return names.length > MAX_DEPTH ? `${names.slice(0, MAX_DEPTH).join('/')}/` : path
}

export interface PathIgnore {
  ignores(path: string): boolean
}

function parseIgnore(text: string): PathIgnore {
  const content = text.split(/\r?\n/).filter(isCheap).join('\n')
  let rules = ignore().add(content)
  let tests = 0
  return {
    ignores(path) {
      if (++tests > MAX_TESTS) {
        rules = ignore().add(content)
        tests = 0
      }
      return rules.ignores(atMaxDepth(path))
    },
  }
}

interface CacheEntry {
  ig: PathIgnore
  mtime: number
}

const cache = new Map<string, CacheEntry>()

export async function getProjectGitignore(projectPath: string): Promise<PathIgnore | null> {
  const filePath = join(projectPath, '.gitignore')

  let info
  try {
    info = await stat(filePath)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`[gitignore] failed to stat ${filePath}:`, e)
    }
    return null
  }

  if (!info.isFile() || info.size > MAX_BYTES) {
    console.warn(`[gitignore] ${filePath} is no file of at most ${MAX_BYTES} bytes, so it is not used`)
    return null
  }

  const cached = cache.get(projectPath)
  if (cached && cached.mtime === info.mtimeMs) return cached.ig

  let content
  try {
    content = await readFile(filePath, 'utf-8')
  } catch (e) {
    console.warn(`[gitignore] failed to read ${filePath}:`, e)
    return null
  }

  const ig = parseIgnore(content)
  cache.set(projectPath, { ig, mtime: info.mtimeMs })
  return ig
}

export function clearGitignoreCache(projectPath: string): void {
  cache.delete(projectPath)
}
