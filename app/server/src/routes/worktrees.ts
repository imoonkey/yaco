import { Hono } from 'hono'
import { realpath } from 'fs/promises'
import { basename } from 'path'
import { withProject, type ProjectEnv } from '../middleware/project'
import type { Project } from '../lib/projects'
import { shareNext, type Runs } from '../lib/share-running'
import { emitWorktreeFlags } from '../lib/notify'
import { fail } from '../lib/response'
import { YACO_WORKTREE_CREATE_TIMEOUT_MS } from '../lib/constants'
import { failFromCliError, runYacoJson } from '../lib/yaco-cli'
import { readJsonObject } from '../middleware/json'
import { listRegisteredWorktrees, worktreeStatuses } from '../lib/worktree'

export interface WorktreeInfo {
  id: string         // absolute path
  name: string
  branch: string     // "task/foo" | "(detached)" | "(bare)"
  head: string       // short sha
  isPrimary: boolean
  dirty: boolean
  ahead: number
  behind: number
  rebasing?: true
}

function worktreeName(path: string, isPrimary: boolean): string {
  const base = basename(path)
  return isPrimary ? `${base} (primary)` : base
}

const app = new Hono<ProjectEnv>()

const runs: Runs<WorktreeInfo[]> = new Map()

async function readWorktrees({ name, path: primaryRoot }: Project): Promise<WorktreeInfo[]> {
  const entries = await listRegisteredWorktrees(primaryRoot)
  const statuses = await worktreeStatuses(primaryRoot, entries, () => emitWorktreeFlags(name))
  return entries.map((e, i) => ({
    id: e.path,
    name: worktreeName(e.path, e.isPrimary),
    branch: e.branch,
    head: e.head,
    isPrimary: e.isPrimary,
    dirty: statuses[i].dirty,
    ahead: statuses[i].ahead,
    behind: statuses[i].behind,
    rebasing: e.rebasing,
  }))
}

app.get('/:project', withProject, async (c) => {
  const { project } = c.var
  return c.json({ worktrees: await shareNext(runs, project.path, () => readWorktrees(project)) })
})

app.post('/:project', withProject, async (c) => {
  const body = await readJsonObject(c)
  if (body instanceof Response) return body
  const { name } = body
  if (typeof name !== 'string' || name.startsWith('-')) return fail(c, 400, 'invalid worktree name') // It must not look like a flag.
  const { project } = c.var
  try {
    const made = await runYacoJson(['worktree', 'create', name, '--json'], YACO_WORKTREE_CREATE_TIMEOUT_MS, { cwd: project.path })
    const { path, reused, hadBranch } = made as { path: string; reused: boolean; hadBranch: boolean }
    return c.json({ id: await realpath(path), reused: reused || hadBranch })
  } catch (e) {
    return failFromCliError(c, e)
  } finally {
    // Also after an error: a provision script that fails leaves a worktree.
    emitWorktreeFlags(project.name)
  }
})

export const worktreeRoutes = app
