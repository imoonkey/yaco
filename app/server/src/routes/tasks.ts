import { Hono } from 'hono'
import { readTaskList } from 'yaco-cli/core/task'
import { isErr } from 'yaco-cli/core/result'
import { fail } from '../lib/response'
import { SESSION_NAME_RE } from '../lib/session-names'
import { shareNext, type Runs } from '../lib/share-running'
import { withProject, type ProjectEnv } from '../middleware/project'
import type { Project } from '../lib/projects'
import { emitRefresh, emitWorktreeFlags } from '../lib/notify'
import { getWorktreeStatuses } from '../lib/worktree'
import { YACO_TASK_COMMAND_TIMEOUT_MS, YACO_TASK_DONE_TIMEOUT_MS } from '../lib/constants'
import { runYacoJson, statusOf, YacoCommandError } from '../lib/yaco-cli'
import { readJsonObject } from '../middleware/json'

const runTaskSet = (id: string, patch: Record<string, unknown>, cwd: string): Promise<unknown> =>
  runYacoJson(
    ['task', 'set', id, '--data', JSON.stringify(patch), '--json'],
    patch.state === 'done' ? YACO_TASK_DONE_TIMEOUT_MS : YACO_TASK_COMMAND_TIMEOUT_MS,
    { cwd },
  )

const app = new Hono<ProjectEnv>()

app.onError((err, c) => {
  if (!(err instanceof YacoCommandError)) {
    console.error('[tasks]', err)
    return fail(c, 500, err.message)
  }
  const status = statusOf(err)
  return fail(c, status, err.reason, status === 400 && err.details ? { details: err.details } : undefined)
})

interface TasksResponse { tasks: Record<string, Record<string, unknown>>; hint?: string }

/** A change can be the reason of a request, so the answer comes from a read that started after
 * it. */
const taskRuns: Runs<TasksResponse> = new Map()

function signalTasksChange(project: Project): void {
  emitRefresh('tasks', [{ project: project.name }])
  emitRefresh('filetree', [{ project: project.name }])
}

async function buildTasksResponse({ name, path: projectPath }: Project): Promise<TasksResponse> {
  const result = await readTaskList({ repoRoot: projectPath, workset: 'all' })
  if (isErr(result)) throw new YacoCommandError('task list', result)
  const tasks = result.value.tasks as Record<string, Record<string, unknown>>

  const statuses = await getWorktreeStatuses(projectPath, tasks as Record<string, { worktree?: string }>, () => emitWorktreeFlags(name))
  for (const task of Object.values(tasks)) {
    const slug = task.worktree as string | undefined
    if (slug && statuses.has(slug)) {
      task.worktreeStatus = statuses.get(slug)
    }
  }
  return { tasks, hint: result.value.hint }
}

app.get('/:project', withProject, async (c) => {
  const proj = c.var.project
  return c.json(await shareNext(taskRuns, proj.path, () => buildTasksResponse(proj)))
})

app.patch('/:project/:taskId', withProject, async (c) => {
  const body = await readJsonObject(c)
  if (body instanceof Response) return body
  const proj = c.var.project
  const data = await runTaskSet(c.req.param('taskId'), body, proj.path)
  signalTasksChange(proj)
  return c.json((data as { task?: object }).task ?? {})
})

app.post('/:project/:taskId/agents', withProject, async (c) => {
  const body = await readJsonObject(c)
  if (body instanceof Response) return body
  const { session } = body
  if (typeof session !== 'string' || !SESSION_NAME_RE.test(session)) return fail(c, 400, 'invalid session name')
  const proj = c.var.project
  const id = c.req.param('taskId') // It must not look like a flag.
  if (id.startsWith('-')) return fail(c, 400, 'invalid task id')
  await runYacoJson(['task', 'attach', id, session, '--json'], YACO_TASK_COMMAND_TIMEOUT_MS, { cwd: proj.path })
  signalTasksChange(proj)
  return c.json({})
})

export const taskRoutes = app
