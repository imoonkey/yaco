import { Hono, type Context } from 'hono'
import { fail } from '../lib/response'
import { loadProjects, type Project } from '../lib/projects'
import { watchProject, unwatchProject } from '../lib/project-watcher'
import { expandHome } from '../lib/constants'
import { runYacoJson, YacoCommandError } from '../lib/yaco-cli'

const app = new Hono()

/** `yaco project add` may `git init` a plan repo, and each change can wait for a lock. */
const PROJECT_TIMEOUT_MS = 15_000

/** Change the registry through the CLI, the one place that locks and validates it. The
 *  `--` keeps a name that starts with a dash from being read as a flag. */
const project = <T>(command: string, ...args: string[]): Promise<T> =>
  runYacoJson(['project', command, '--json', '--', ...args], PROJECT_TIMEOUT_MS) as Promise<T>

const STATUS_BY_CODE: Record<string, 400 | 404 | 409> = {
  INVALID: 400,
  USAGE: 400,
  ERR_INVALID_ARG_VALUE: 400, // a NUL byte in a name or a path
  CONFLICT: 409,
  NOT_FOUND: 404,
}

/** The HTTP response for an error of `yaco project`. */
function failFromError(c: Context, e: unknown): Response {
  const { code = '', message } = e as { code?: string; message: string }
  return fail(c, STATUS_BY_CODE[code] ?? 500, e instanceof YacoCommandError ? e.reason : message)
}

app.get('/', async (c) => {
  const projects = await loadProjects()
  return c.json(projects)
})

app.post('/', async (c) => {
  const body = await c.req.json<Partial<Project>>()
  if (!body.name || !body.path) {
    return fail(c, 400, 'name and path required')
  }
  try {
    const { project: added } = await project<{ project: Project }>('add', body.name, expandHome(body.path))
    // Start watching immediately so a project registered at runtime gets live
    // file-tree / git SSE without a server restart.
    await watchProject(added)
    return c.json(added, 201)
  } catch (e) {
    return failFromError(c, e)
  }
})

app.post('/reorder', async (c) => {
  const body = await c.req.json<{ order?: string[] }>()
  const order = Array.isArray(body.order) ? body.order : null
  if (!order || order.length === 0 || !order.every((name) => typeof name === 'string' && name.length > 0)) {
    return c.json({ error: 'order must be a non-empty array of project names' }, 400)
  }

  try {
    const { projects } = await project<{ projects: Project[] }>('reorder', ...order)
    return c.json(projects)
  } catch (e) {
    return failFromError(c, e)
  }
})

app.delete('/:name', async (c) => {
  try {
    const { project: removed } = await project<{ project: Project }>('remove', c.req.param('name'))
    unwatchProject(removed.path)
    return c.json({})
  } catch (e) {
    return failFromError(c, e)
  }
})

export const projectRoutes = app
