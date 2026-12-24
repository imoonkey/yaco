/** The GET is in process: a `yaco task list` would cost ~100 ms for each request. Every change is
 * a `yaco task` command: it has the lock and the gate, and one writer owns the file. */

import { Hono, type Context } from 'hono'
import { readTaskList } from 'yaco-cli/core/task'
import { isErr } from 'yaco-cli/core/result'
import { fail } from '../lib/response'
import { shareNext, type Runs } from '../lib/share-running'
import { withProject, type ProjectEnv } from '../middleware/project'
import type { Project } from '../lib/projects'
import { emitRefresh } from '../lib/notify'
import { getWorktreeStatuses } from '../lib/worktree'
import { YACO_TASK_COMMAND_TIMEOUT_MS, YACO_TASK_DONE_TIMEOUT_MS } from '../lib/constants'
import { runYacoJson, statusOf, YacoCommandError } from '../lib/yaco-cli'
import { readJsonObject } from '../middleware/json'

const runYacoTask = (args: string[], cwd: string): Promise<unknown> =>
  runYacoJson(['task', ...args, '--json'], YACO_TASK_COMMAND_TIMEOUT_MS, { cwd })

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
  // At once: the watcher is later.
  emitRefresh('tasks', [{ project: project.name }])
  emitRefresh('filetree', [{ project: project.name }])
}

async function buildTasksResponse(projectPath: string): Promise<TasksResponse> {
  // `repoRoot` is explicit, so two projects can be read at the same time.
  const result = await readTaskList({ repoRoot: projectPath, workset: 'all' })
  if (isErr(result)) throw new YacoCommandError('task list', result)
  // Each call builds new objects, so a change of them is safe.
  const tasks = result.value.tasks as Record<string, Record<string, unknown>>

  const statuses = await getWorktreeStatuses(projectPath, tasks as Record<string, { worktree?: string }>)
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
  return c.json(await shareNext(taskRuns, proj.path, () => buildTasksResponse(proj.path)))
})

async function setTask(c: Context<ProjectEnv>, body: Record<string, unknown>): Promise<Response> {
  const proj = c.var.project
  const data = await runTaskSet(c.req.param('taskId')!, body, proj.path)
  signalTasksChange(proj)
  return c.json((data as { task?: object }).task ?? {})
}

app.patch('/:project/:taskId', withProject, async (c) => {
  const body = await readJsonObject(c)
  return body instanceof Response ? body : setTask(c, body)
})

app.put('/:project/:taskId', withProject, async (c) => {
  const body = await readJsonObject(c)
  if (body instanceof Response) return body
  if (!body.title || !body.description || !body.acceptCriteria) {
    return fail(c, 400, 'title, description, and acceptCriteria are required')
  }
  return setTask(c, body)
})

app.delete('/:project/:taskId', withProject, async (c) => {
  const proj = c.var.project
  await runYacoTask(['rm', c.req.param('taskId')], proj.path)
  signalTasksChange(proj)
  return c.json({ deleted: true })
})

app.post('/:project/:taskId/archive', withProject, async (c) => {
  const proj = c.var.project
  await runYacoTask(['archive', c.req.param('taskId')], proj.path)
  signalTasksChange(proj)
  return c.json({ archived: true })
})

app.post('/:project/bulk', withProject, async (c) => {
  const proj = c.var.project

  const body = await readJsonObject(c)
  if (body instanceof Response) return body

  const ids = body.ids as string[] | undefined
  const patch = body.patch as Record<string, unknown> | undefined
  if (!Array.isArray(ids) || !ids.length || !patch || typeof patch !== 'object') {
    return fail(c, 400, 'ids and patch are required')
  }

  const updated: string[] = []
  for (const id of ids) {
    try {
      await runTaskSet(id, patch, proj.path)
    } catch (e) {
      if (e instanceof YacoCommandError && statusOf(e) === 400) return fail(c, 400, `failed on ${id}: ${e.reason}`)
      throw e
    }
    updated.push(id)
  }

  signalTasksChange(proj)
  return c.json({ updated })
})

export const taskRoutes = app
