/** Task routes.
 *
 *  The GET is in process: `yaco-cli/core/task#readTaskList` is the same
 *  function `yaco task list --workset all --json` renders, so this route reads
 *  the graph without paying a ~100 ms spawn per request.
 *
 *  Every mutation is a `yaco task` command: it has the tasks-file lock and the
 *  repository gate, and one writer owns the file.
 */

import { Hono, type Context } from 'hono'
import { readTaskList } from 'yaco-cli/core/task'
import { isErr } from 'yaco-cli/core/result'
import { fail } from '../lib/response'
import { withProject, type ProjectEnv } from '../middleware/project'
import type { Project } from '../lib/projects'
import { emitRefresh } from '../lib/notify'
import { getWorktreeStatuses } from '../lib/worktree'
import { YACO_TASK_COMMAND_TIMEOUT_MS, YACO_TASK_DONE_TIMEOUT_MS } from '../lib/constants'
import { runYacoJson, statusOf, YacoCommandError } from '../lib/yaco-cli'
import { readJsonObject } from '../middleware/json'

/** Run `yaco task <args>` in the repo. */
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

/** Coalesce concurrent identical GET /:project requests by effective project path
 *  (so worktree variants don't share the main repo's promise). */
const tasksInflight = new Map<string, Promise<TasksResponse>>()

function invalidateTasksCache(project: Project): void {
  tasksInflight.delete(project.path)
  // Push the dedicated 'tasks' channel so the Task Graph / Gantt / detail views
  // (which subscribe to 'tasks', not 'filetree') repaint immediately on an
  // app-initiated mutation, without waiting on the file watcher or 60s poll.
  emitRefresh('tasks', [{ project: project.name }])
  emitRefresh('filetree', [{ project: project.name }])
}

async function buildTasksResponse(projectPath: string): Promise<TasksResponse> {
  // Return every workset (active, backlog, archive); the workspace filters
  // client-side. `repoRoot` is explicit, so two projects read concurrently
  // without either touching process cwd or environment.
  const result = await readTaskList({ repoRoot: projectPath, workset: 'all' })
  if (isErr(result)) throw new YacoCommandError('task list', result)
  // The store is built fresh per call, so enriching these records below
  // mutates nothing another request can see.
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

// GET /:project — Read tasks
app.get('/:project', withProject, async (c) => {
  const proj = c.var.project
  const key = proj.path
  let pending = tasksInflight.get(key)
  if (!pending) {
    pending = buildTasksResponse(proj.path)
      .finally(() => tasksInflight.delete(key))
    tasksInflight.set(key, pending)
  }
  return c.json(await pending)
})

async function setTask(c: Context<ProjectEnv>, body: Record<string, unknown>): Promise<Response> {
  const proj = c.var.project
  const data = await runTaskSet(c.req.param('taskId')!, body, proj.path)
  invalidateTasksCache(proj)
  return c.json((data as { task?: object }).task ?? {})
}

// PATCH /:project/:taskId — Update task (partial)
app.patch('/:project/:taskId', withProject, async (c) => {
  const body = await readJsonObject(c)
  return body instanceof Response ? body : setTask(c, body)
})

// PUT /:project/:taskId — Create task
app.put('/:project/:taskId', withProject, async (c) => {
  const body = await readJsonObject(c)
  if (body instanceof Response) return body
  if (!body.title || !body.description || !body.acceptCriteria) {
    return fail(c, 400, 'title, description, and acceptCriteria are required')
  }
  return setTask(c, body)
})

// DELETE /:project/:taskId — Delete task
app.delete('/:project/:taskId', withProject, async (c) => {
  const proj = c.var.project
  await runYacoTask(['rm', c.req.param('taskId')], proj.path)
  invalidateTasksCache(proj)
  return c.json({ deleted: true })
})

// POST /:project/:taskId/archive — Archive a task
app.post('/:project/:taskId/archive', withProject, async (c) => {
  const proj = c.var.project
  await runYacoTask(['archive', c.req.param('taskId')], proj.path)
  invalidateTasksCache(proj)
  return c.json({ archived: true })
})

// POST /:project/bulk — Bulk update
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

  invalidateTasksCache(proj)
  return c.json({ updated })
})

export const taskRoutes = app
