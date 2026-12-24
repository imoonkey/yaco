import ignore, { type Ignore } from 'ignore'
import { readFile, stat } from 'fs/promises'
import { join } from 'path'

interface CacheEntry {
  ig: Ignore
  mtime: number
}

const cache = new Map<string, CacheEntry>()

export async function getProjectGitignore(projectPath: string): Promise<Ignore | null> {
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

  const ig = ignore().add(content)
  cache.set(projectPath, { ig, mtime: info.mtimeMs })
  return ig
}

export function clearGitignoreCache(projectPath: string): void {
  cache.delete(projectPath)
}
