/** The flat list of the files and folders below a folder: what quick-open and the file
 *  picker of the chat search in. Paths are relative to that folder. */
import { readdir, stat, realpath } from 'fs/promises'
import { execFile, type ExecFileException } from 'child_process'
import { promisify } from 'util'
import { join, relative, basename } from 'path'
import { getProjectGitignore } from './gitignore'
import { getColocatedRepos } from './colocatedRepos'
import { GIT_MAX_BUFFER, SEARCH_INDEX_BUDGET, SEARCH_INDEX_GIT_TIMEOUT_MS } from './constants'
import { gitReadOptions } from './gitReadOptions'

const execFileAsync = promisify(execFile)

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

/** Recursively list every file under an already-known symlinked directory.
 *  ancestors holds realpath()s of dirs we're currently inside (per recursion path),
 *  so cycles like loop -> . terminate while two distinct top-level aliases pointing
 *  to the same target can both still be indexed. Colocated repo roots are skipped:
 *  their own git ls-files already indexed them, honoring their .gitignore. */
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

/** Find top-level symlinked directories and collect the files inside them.
 *  git ls-files doesn't follow symlinks, so we recover those here.
 *  Top-level only: avoids walking the entire project tree (which can be 100k+ dirs
 *  on monorepos with large gitignored data dirs). Nested symlinked dirs are not indexed.
 *  colocated holds repo paths already indexed via their own git ls-files — re-walking
 *  one (a symlinked-in repo, or one below a symlinked `.yaco`) would leak its
 *  .gitignored files, so the walk stops at each of them. */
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
    // Skip self/ancestor links (loop -> ., link -> ..) that would re-enter the project tree
    if (real === projectReal || projectReal.startsWith(real + '/')) continue
    await walkSymlinkedDir(abs, entry.name, seen, files, new Set([real]), colocated)
  }
}

/** True when git did not end in time: the files are then not known. */
const timedOut = (e: unknown) => (e as ExecFileException).killed === true

/** With `includeIgnored` also the files that git ignores. Rejects when git does not end in time. */
export async function buildSearchIndex(root: string, includeIgnored: boolean): Promise<SearchEntry[]> {
  const toFile = (p: string) => ({ name: basename(p), path: p, type: 'file' as const })

  /** Derive unique directory paths from a list of file entries */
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

  // `-z`: without it git quotes a name that is not plain ASCII.
  const lsFiles = async (cwd: string, args: string[]) =>
    (await execFileAsync('git', ['ls-files', '-z', ...args], { ...gitReadOptions(cwd), maxBuffer: GIT_MAX_BUFFER, timeout: SEARCH_INDEX_GIT_TIMEOUT_MS })).stdout.split('\0').filter(Boolean)

  try {
    const files = (await lsFiles(root, ['--cached', '--others', '--exclude-standard'])).map(toFile)
    // One seen-set spans host + ignored + colocated + symlink-recovery, so a path
    // surfaced by one source is never re-listed by another (deterministic order).
    const seen = new Set(files.map(f => f.path))

    if (includeIgnored) {
      try {
        for (const p of await lsFiles(root, ['--others', '--ignored', '--exclude-standard'])) {
          if (seen.has(p)) continue
          // Skip files under hardcoded IGNORE dirs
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

    // Colocated repos: git ls-files never descends into a nested repo, so run it
    // per repo (host first, then repos sorted by prefix) and merge with a <repo>/
    // prefix. The repo's own .gitignore (logs/locks) is honored by --exclude-standard.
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

    // git ls-files doesn't follow symlinked directories — walk top-level symlinks
    // separately (skipping any symlinked-in colocated repo already indexed above).
    await collectSymlinkedFiles(root, seen, files, new Set(repos))

    addDirs(files)
    return files
  } catch (e) {
    if (timedOut(e)) throw e
    // Non-git project: fall back to recursive walk (colocated repos, if any, are
    // plain dirs on disk and get walked here — no separate ls-files merge).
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
