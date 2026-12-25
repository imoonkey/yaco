import { createMiddleware } from 'hono/factory'
import { fail } from '../lib/response'
import { loadProjects, type Project } from '../lib/projects'
import { openWorktree } from '../lib/open-worktree'

export type ProjectEnv = { Variables: { project: Project } }

export const withProject = createMiddleware<ProjectEnv>(async (c, next) => {
  const projectName = c.req.param('project')
  const projects = await loadProjects()
  const proj = projects.find(p => p.name === projectName)
  if (!proj) return fail(c, 404, 'project not found')

  // Not by truth: an empty `?worktree=` is a bad request and must not get the primary.
  const worktree = c.req.query('worktree')
  const path = worktree === undefined ? proj.path : await openWorktree(proj, worktree)
  if (path === null) return fail(c, 404, 'worktree not found')
  c.set('project', path === proj.path ? proj : { ...proj, path })
  await next()
})
