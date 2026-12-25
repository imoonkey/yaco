import { realpath } from 'fs/promises'
import { isAbsolute } from 'path'
import { createMiddleware } from 'hono/factory'
import { fail } from '../lib/response'
import { loadProjects, type Project } from '../lib/projects'
import { listRegisteredWorktrees } from '../lib/worktree'
import { ensureWorktreeWatched } from '../lib/project-watcher'

export type ProjectEnv = { Variables: { project: Project } }

async function canonicalize(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch {
    return null
  }
}

/** Only a worktree that git lists for the project, by real path on both sides. Git runs in the
 * project root and never inside the path that was sent. Null gives a 404. */
async function resolveWorktree(primaryRoot: string, candidate: string): Promise<string | null> {
  if (!isAbsolute(candidate)) return null
  const candidateReal = await canonicalize(candidate)
  if (!candidateReal) return null

  const registered = await listRegisteredWorktrees(primaryRoot)
  const allowed = await Promise.all(registered.map(e => canonicalize(e.path)))
  return allowed.includes(candidateReal) ? candidateReal : null
}

export const withProject = createMiddleware<ProjectEnv>(async (c, next) => {
  const projectName = c.req.param('project')
  const projects = await loadProjects()
  const proj = projects.find(p => p.name === projectName)
  if (!proj) return fail(c, 404, 'project not found')

  // Not by truth: an empty `?worktree=` is a bad request and must not get the primary.
  const worktree = c.req.query('worktree')
  if (worktree !== undefined) {
    const resolved = await resolveWorktree(proj.path, worktree)
    if (!resolved) return fail(c, 404, 'worktree not found')
    // The caches have the project path as their key, so the primary must always give that one.
    const projectRoot = await canonicalize(proj.path)
    if (resolved === projectRoot) {
      c.set('project', proj)
    } else {
      // Not awaited: the first scan must not hold the response.
      void ensureWorktreeWatched(resolved, { project: proj.name, worktree }).catch(err => {
        console.warn(`[project] failed to watch worktree ${resolved}:`, err)
      })
      c.set('project', { ...proj, path: resolved })
    }
  } else {
    c.set('project', proj)
  }
  await next()
})
