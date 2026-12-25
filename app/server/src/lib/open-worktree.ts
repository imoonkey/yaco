import { realpath } from 'fs/promises'
import { ensureWorktreeWatched, showWorktrees } from './project-watcher'
import { loadProjects, type Project } from './projects'
import { listRegisteredWorktrees } from './worktree'
import type { RefreshScope } from './notify'

async function canonicalize(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch {
    return null
  }
}

/** Only a worktree that git lists for the project, by its real path or as git writes it, because the
 * watcher keeps each spelling. Git runs in the project root and never inside the path that was sent. */
async function resolveWorktree(primaryRoot: string, candidate: string): Promise<string | null> {
  const candidateReal = await canonicalize(candidate)
  if (!candidateReal) return null

  const registered = await listRegisteredWorktrees(primaryRoot)
  if (candidate !== candidateReal && !registered.some(e => e.path === candidate)) return null
  const allowed = await Promise.all(registered.map(e => canonicalize(e.path)))
  return allowed.includes(candidateReal) ? candidateReal : null
}

/** The path of the worktree, which gets a watch, or null when it is none of the project. */
export async function openWorktree(project: Project, worktree: string): Promise<string | null> {
  const resolved = await resolveWorktree(project.path, worktree)
  if (!resolved) return null
  // The caches have the project path as their key, so the primary must always give that one.
  if (resolved === await canonicalize(project.path)) return project.path
  // Not awaited: the first scan must not hold the response.
  void ensureWorktreeWatched(resolved, { project: project.name, worktree }).catch(err => {
    console.warn(`[project] failed to watch worktree ${resolved}:`, err)
  })
  return resolved
}

/** The watch can be closed by now: other pages can ask between the first request of this page and
 * its message. */
export async function openShownWorktrees(page: object, shown: Required<RefreshScope>[]): Promise<void> {
  showWorktrees(page, shown)
  const projects = await loadProjects()
  await Promise.all(shown.map(({ project, worktree }) => {
    const found = projects.find(p => p.name === project)
    return found && openWorktree(found, worktree)
  }))
}
