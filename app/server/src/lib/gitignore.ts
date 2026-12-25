import ignore from 'ignore'
import { readFile, stat } from 'fs/promises'
import { join } from 'path'

/** `ignore` keeps a result for each path that it ever tested, and agents make new temporary names
 * all the time. */
const MAX_TESTS = 10_000

/** A repository can bring any `.gitignore`, and one test runs in the event loop. The limits of a
 * rule bound one test: the regular expressions of `ignore` need time in the power of the number of
 * stars. The time limit bounds all tests together. */
const MAX_BYTES = 32 * 1024
const MAX_RULE_LENGTH = 1_000
const MAX_DEPTH = 64
const MAX_STARS = 4
/** Without the `**` that stand for folders. */
const MAX_STARS_IN_NAMES = 3
const MAX_STARS_IN_NAME = 2
/** Measured: real files need less than 0.1 ms for each test. */
const SLOW_TEST_MS = 1
const MAX_SLOW_MS = 500

export interface PathIgnore {
  ignores(path: string): boolean
}

const starsIn = (text: string): number => text.match(/(?<!\\)\*+/g)?.length ?? 0

function isCheap(rule: string): boolean {
  const inNames = rule.split('/').filter(name => name !== '**').map(starsIn)
  return rule.length <= MAX_RULE_LENGTH
    && starsIn(rule) <= MAX_STARS
    && inNames.reduce((sum, stars) => sum + stars, 0) <= MAX_STARS_IN_NAMES
    && inNames.every(stars => stars <= MAX_STARS_IN_NAME)
}

function parseIgnore(text: string, onGiveUp: (reason: string) => void): PathIgnore {
  const content = text.split(/\r?\n/).filter(isCheap).join('\n')
  let rules = ignore().add(content)
  let tests = 0
  let spentMs = 0
  let gaveUp = false

  function giveUp(reason: string): boolean {
    gaveUp = true
    onGiveUp(reason)
    return false
  }

  function test(path: string): boolean {
    if (++tests > MAX_TESTS) {
      rules = ignore().add(content)
      tests = 1
      spentMs = 0
    }
    const start = performance.now()
    const isIgnored = rules.ignores(path)
    spentMs += performance.now() - start
    return isIgnored
  }

  return {
    /** What is below an ignored folder is ignored. Folder by folder, so that the time limit also
     * stops inside a long path. */
    ignores(path) {
      const names = path.split('/')
      const last = Math.min(names.length, MAX_DEPTH)
      try {
        for (let depth = 1; depth <= last && !gaveUp; depth++) {
          if (test(depth === names.length ? path : `${names.slice(0, depth).join('/')}/`)) return true
          if (spentMs > MAX_SLOW_MS && spentMs / tests > SLOW_TEST_MS) return giveUp('its rules are too slow')
        }
      } catch (e) {
        return giveUp((e as Error).message.slice(0, 200))
      }
      return false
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

  const ig = parseIgnore(content, reason => console.warn(`[gitignore] ${filePath} is not used any more: ${reason}`))
  cache.set(projectPath, { ig, mtime: info.mtimeMs })
  return ig
}

export function clearGitignoreCache(projectPath: string): void {
  cache.delete(projectPath)
}
