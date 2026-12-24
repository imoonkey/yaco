/** A colocated repo is a folder with its own repo that the host does not track and its root
 * `.gitignore` does not name, such as `.yaco/plan`. -> See: `colocatedRepos` in
 * doc/main/app/backend/libs.md */

import type { ExecFileException } from 'child_process'
import { existsSync } from 'fs'
import { readdir, realpath, stat } from 'fs/promises'
import { join } from 'path'
import { PLAN_DIR } from 'yaco-cli/core/paths'
import { getProjectGitignore } from './gitignore'
import { readGit } from './read-git'

const CACHE_TTL_MS = 2_000

interface CacheEntry {
  repos: string[]
  ts: number
}

const cache = new Map<string, CacheEntry>()

export function clearColocatedReposCache(): void {
  cache.clear()
}

export async function getColocatedRepos(projectPath: string): Promise<string[]> {
  const key = await realpath(projectPath).catch(() => projectPath)
  const cached = cache.get(key)
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.repos

  const repos = await detect(projectPath, cached?.repos)
  cache.set(key, { repos, ts: Date.now() })
  return repos
}

/** Without an answer of git in time: the candidates that are `known` from before, else each one. */
async function detect(projectPath: string, known?: string[]): Promise<string[]> {
  const projectReal = await realpath(projectPath).catch(() => null)
  const candidates = [...(await childDirNames(projectPath)), PLAN_DIR]
  const repos: string[] = []
  for (const rel of candidates) {
    if (await isRepoDir(projectPath, projectReal, rel)) repos.push(rel)
  }
  if (repos.length === 0) return []

  const tracked = await trackedPaths(projectPath)
  const ig = await getProjectGitignore(projectPath)

  return repos
    .filter((rel) => tracked ? !tracked.some((p) => p === rel || p.startsWith(`${rel}/`)) : known?.includes(rel) ?? true)
    .filter((rel) => !(ig?.ignores(`${rel}/`) ?? false))
    .sort()
}

async function childDirNames(projectPath: string): Promise<string[]> {
  try {
    const entries = await readdir(projectPath, { withFileTypes: true })
    return entries.map((e) => e.name).filter((name) => name !== '.git')
  } catch {
    return []
  }
}

/** Not a link that leads back into the host (loop -> ., link -> ..). */
async function isRepoDir(projectPath: string, projectReal: string | null, rel: string): Promise<boolean> {
  const abs = join(projectPath, rel)
  let real: string
  try {
    real = await realpath(abs)
    if (!(await stat(real)).isDirectory()) return false
  } catch {
    return false
  }
  if (projectReal && (real === projectReal || projectReal.startsWith(`${real}/`))) return false
  return existsSync(join(abs, '.git'))
}

/** Null when git does not answer in time. A submodule is one path, its own folder. */
async function trackedPaths(projectPath: string): Promise<string[] | null> {
  try {
    const { stdout, error } = await readGit(projectPath, ['ls-files', '-z'])
    if (error) throw error
    return stdout.split('\0').filter(Boolean)
  } catch (e) {
    return (e as ExecFileException).killed ? null : []
  }
}
