import { Hono } from 'hono'
import { basename } from 'path'
import { withProject, type ProjectEnv } from '../middleware/project'
import type { Project } from '../lib/projects'
import { shareNext, type Runs } from '../lib/share-running'
import { emitWorktreeFlags } from '../lib/notify'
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
  }))
}

app.get('/:project', withProject, async (c) => {
  const { project } = c.var
  return c.json({ worktrees: await shareNext(runs, project.path, () => readWorktrees(project)) })
})

export const worktreeRoutes = app
