import { readdir, stat, realpath } from 'fs/promises'
import type { ExecFileException } from 'child_process'
import { join, relative, basename } from 'path'
import { getProjectGitignore } from './gitignore'
import { getColocatedRepos } from './colocatedRepos'
import { SEARCH_INDEX_BUDGET, SEARCH_INDEX_GIT_TIMEOUT_MS } from './constants'
import { readGit } from './read-git'

export interface SearchEntry {
  name: string
  path: string
  type: 'file' | 'dir'
}

const IGNORE = new Set([
  '.git', '.DS_Store', 'node_modules', '.next', 'dist', 'build',
  '__pycache__', '.svn', '.hg', 'Thumbs.db',
])

export function shouldIgnoreEntry(name: string): boolean {
  return IGNORE.has(name)
}

/** `ancestors` has the real paths of the folders around it: this ends a loop, but two links to
 * one folder both get into the index. A colocated repo is there already. */
async function walkSymlinkedDir(
  dir: string, relPrefix: string, seen: Set<string>,
  files: SearchEntry[],
  ancestors: Set<string>, colocated: Set<string>
) {
  let entries
  try { entries = await readdir(dir, { withFileTypes: true }) } catch { return }
  for (const entry of entries) {
    if (shouldIgnoreEntry(entry.name)) continue
    const relPath = join(relPrefix, entry.name)
    const abs = join(dir, entry.name)
    let isDir = entry.isDirectory()
    if (entry.isSymbolicLink()) {
      try { isDir = (await stat(abs)).isDirectory() } catch { continue }
    }
    if (isDir) {
      if (colocated.has(relPath)) continue
      let real
      try { real = await realpath(abs) } catch { continue }
      if (ancestors.has(real)) continue
      ancestors.add(real)
      await walkSymlinkedDir(abs, relPath, seen, files, ancestors, colocated)
      ancestors.delete(real)
    } else if (!seen.has(relPath)) {
      seen.add(relPath)
      files.push({ name: entry.name, path: relPath, type: 'file' })
    }
  }
}

/** git ls-files does not follow links. Only those at the top: a walk of the whole tree is too
 * slow. A walk into a colocated repo would show the files that it ignores. */
async function collectSymlinkedFiles(
  projectPath: string, seen: Set<string>,
  files: SearchEntry[],
  colocated: Set<string> = new Set()
) {
  let entries
  try { entries = await readdir(projectPath, { withFileTypes: true }) } catch { return }
  let projectReal: string
  try { projectReal = await realpath(projectPath) } catch { return }
  for (const entry of entries) {
    if (!entry.isSymbolicLink() || shouldIgnoreEntry(entry.name) || colocated.has(entry.name)) continue
    const abs = join(projectPath, entry.name)
    let isDir, real
    try {
      isDir = (await stat(abs)).isDirectory()
      real = await realpath(abs)
    } catch { continue }
    if (!isDir) continue
    // A link to the project itself or above it (loop -> ., link -> ..).
    if (real === projectReal || projectReal.startsWith(real + '/')) continue
    await walkSymlinkedDir(abs, entry.name, seen, files, new Set([real]), colocated)
  }
}

/** The files are then not known. */
const timedOut = (e: unknown) => (e as ExecFileException).killed === true

/** Rejects when git does not end in time. */
export async function buildSearchIndex(root: string, includeIgnored: boolean): Promise<SearchEntry[]> {
  const toFile = (p: string) => ({ name: basename(p), path: p, type: 'file' as const })

  function addDirs(files: SearchEntry[]) {
    const seen = new Set(files.map(f => f.path))
    for (const f of [...files]) {
      const parts = f.path.split('/')
      for (let i = 1; i < parts.length; i++) {
        const dirPath = parts.slice(0, i).join('/')
        if (seen.has(dirPath)) continue
        seen.add(dirPath)
        files.push({ name: parts[i - 1], path: dirPath, type: 'dir' })
      }
    }
  }

  // Without `-z` git quotes a name that is not plain ASCII.
  const lsFiles = async (cwd: string, args: string[]) => {
    const { stdout, error } = await readGit(cwd, ['ls-files', '-z', ...args], { timeout: SEARCH_INDEX_GIT_TIMEOUT_MS })
    if (error) throw error
    return stdout.split('\0').filter(Boolean)
  }

  try {
    const files = (await lsFiles(root, ['--cached', '--others', '--exclude-standard'])).map(toFile)
    // One set for all sources, so that no path is there twice.
    const seen = new Set(files.map(f => f.path))

    if (includeIgnored) {
      try {
        for (const p of await lsFiles(root, ['--others', '--ignored', '--exclude-standard'])) {
          if (seen.has(p)) continue
          const topDir = p.split('/')[0]
          if (shouldIgnoreEntry(topDir)) continue
          seen.add(p)
          files.push(toFile(p))
        }
      } catch (e) {
        if (timedOut(e)) throw e
        console.warn('[files] git ls-files --ignored failed (may be shallow clone):', e)
      }
    }

    // git ls-files does not go into a nested repo.
    const repos = await getColocatedRepos(root)
    for (const repo of repos) {
      try {
        for (const p of await lsFiles(join(root, repo), ['--cached', '--others', '--exclude-standard'])) {
          const full = `${repo}/${p}`
          if (seen.has(full)) continue
          seen.add(full)
          files.push(toFile(full))
        }
      } catch (e) {
        if (timedOut(e)) throw e
        console.warn(`[files] git ls-files in colocated repo ${repo} failed:`, e)
      }
    }

    await collectSymlinkedFiles(root, seen, files, new Set(repos))

    addDirs(files)
    return files
  } catch (e) {
    if (timedOut(e)) throw e
    const ig = includeIgnored ? null : await getProjectGitignore(root)
    const files: SearchEntry[] = []

    async function walk(dir: string) {
      if (files.length >= SEARCH_INDEX_BUDGET) return
      let entries
      try { entries = await readdir(dir, { withFileTypes: true }) } catch (e) { console.warn(`[files] walk readdir failed for ${dir}:`, e); return }
      for (const entry of entries) {
        if (files.length >= SEARCH_INDEX_BUDGET) return
        if (shouldIgnoreEntry(entry.name)) continue
        const relPath = relative(root, join(dir, entry.name))
        const isDir = entry.isDirectory()
        if (ig && ig.ignores(isDir ? relPath + '/' : relPath)) continue
        if (isDir) {
          await walk(join(dir, entry.name))
        } else {
          files.push({ name: entry.name, path: relPath, type: 'file' })
        }
      }
    }

    await walk(root)
    addDirs(files)
    return files
  }
}
