import ignore from 'ignore'
import { readFile, stat } from 'fs/promises'
import { join } from 'path'

/** `ignore` keeps a result for each path that it ever tested, and agents make new temporary names
 * all the time. */
const MAX_TESTS = 10_000

export interface PathIgnore {
  ignores(path: string): boolean
}

function parseIgnore(content: string): PathIgnore {
  let rules = ignore().add(content)
  let tests = 0
  return {
    ignores(path) {
      if (++tests > MAX_TESTS) {
        rules = ignore().add(content)
        tests = 0
      }
      return rules.ignores(path)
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
