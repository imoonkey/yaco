import { Hono } from 'hono'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { fail } from '../lib/response'
import { loadProjects, type Project } from '../lib/projects'
import { watchProject, unwatchProject } from '../lib/project-watcher'
import { expandHome, YACO_PATH } from '../lib/constants'

const app = new Hono()
const exec = promisify(execFile)

/** `yaco project add` may `git init` a plan repo, and each change can wait for a lock. */
const PROJECT_TIMEOUT_MS = 15_000

/** The `{ok:false,error:{code,message}}` line a failing `--json` command writes to stderr. */
function cliError(stderr: string): { code?: string; message?: string } | null {
  const line = stderr.trim().split('\n').pop() ?? ''
  try {
    const parsed = JSON.parse(line) as { ok?: boolean; error?: { code?: string; message?: string } }
    return parsed.ok === false && parsed.error ? parsed.error : null
  } catch {
    return null
  }
}

/** Change the registry through the CLI, the one place that locks and validates it. The
 *  `--` keeps a name that starts with a dash from being read as a flag. */
async function project<T>(command: string, ...args: string[]): Promise<T> {
  try {
    const { stdout } = await exec(YACO_PATH, ['project', command, '--json', '--', ...args], { timeout: PROJECT_TIMEOUT_MS })
    return (JSON.parse(stdout) as { data: T }).data
  } catch (e) {
    throw cliError((e as { stderr?: string }).stderr ?? '') ?? e
  }
}

/** The HTTP response for an error of `yaco project`. */
function failFromError(c: Parameters<typeof fail>[0], e: unknown): ReturnType<typeof fail> {
  const code = (e as { code?: string }).code
  const message = (e as { message?: string }).message ?? 'project operation failed'
  switch (code) {
    case 'INVALID':
    case 'USAGE':
    case 'ERR_INVALID_ARG_VALUE': // a NUL byte in a name or a path
      return fail(c, 400, message)
    case 'CONFLICT':
      return fail(c, 409, message)
    case 'NOT_FOUND':
      return fail(c, 404, message)
    default:
      return fail(c, 500, message)
  }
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
