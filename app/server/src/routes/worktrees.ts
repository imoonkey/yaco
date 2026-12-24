import { Hono } from 'hono'
import { basename } from 'path'
import { withProject, type ProjectEnv } from '../middleware/project'
import { shareNext, type Runs } from '../lib/share-running'
import { listRegisteredWorktrees, worktreeStatuses } from '../lib/worktree'

/** Shape returned to the UI for one worktree (path-identified, status-enriched). */
export interface WorktreeInfo {
  id: string         // absolute path — stable identifier (replaces slug)
  name: string       // display label
  branch: string     // "task/foo" | "(detached)" | "(bare)"
  head: string       // short sha
  isPrimary: boolean
  dirty: boolean
  ahead: number
  behind: number
}

/** primary -> "<repo> (primary)"; everything else (incl. external worktrees and
 *  `.yaco/worktrees/<slug>`) -> the directory basename. */
function worktreeName(path: string, isPrimary: boolean): string {
  const base = basename(path)
  return isPrimary ? `${base} (primary)` : base
}

const app = new Hono<ProjectEnv>()

/** Many pages ask at the same time, and one read is work for each worktree. */
const runs: Runs<WorktreeInfo[]> = new Map()

async function readWorktrees(primaryRoot: string): Promise<WorktreeInfo[]> {
  const entries = await listRegisteredWorktrees(primaryRoot)
  const statuses = await worktreeStatuses(primaryRoot, entries)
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

// GET /:project — every git-registered worktree (primary + linked), status-enriched.
app.get('/:project', withProject, async (c) => {
  const { path } = c.var.project
  return c.json({ worktrees: await shareNext(runs, path, () => readWorktrees(path)) })
})

export const worktreeRoutes = app
