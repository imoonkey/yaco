import { existsSync, realpathSync } from 'fs'
import { execFile } from 'child_process'
import { worktreePath, worktreeBranch } from 'yaco-cli/core/worktree'
import { gitReadEnv } from './constants'

export interface WorktreeStatus {
  active: boolean
  dirty: boolean
  branch: string
  ahead: number
  behind: number
}

/** One entry from `git worktree list --porcelain`, with display-ready identity. */
export interface WorktreeEntry {
  path: string       // absolute path git reports for the worktree (stable id)
  branch: string     // "task/foo" | "(detached)" | "(bare)"
  head: string       // short sha ("" for a bare entry)
  isPrimary: boolean // the main working tree (git always lists it first)
}

export interface AheadBehind {
  ahead: number
  behind: number
}

// Each spawn blocks the event loop while the kernel copies this large process,
// so a fan-out over many worktrees must not start every git call at once.
const GIT_CONCURRENCY = 4
let gitRunning = 0
/** Waiting calls of each queue. The queues take turns, the first one is next. */
const gitWaiting = new Map<string, Array<() => void>>()

/** The queue of the calls that are made once for each request. */
const ONCE = ''

/** Run git in a slot. `queue` is the repo for a call that is made for each of its
 *  worktrees. `onRun` gets the run time of git, without the wait for the slot. */
async function git(queue: string, cwd: string, args: string[], onRun?: (ms: number) => void): Promise<string> {
  if (gitRunning < GIT_CONCURRENCY) gitRunning++
  else {
    await new Promise<void>(resolve => { // slot handed over by the finisher
      const calls = gitWaiting.get(queue)
      if (calls) calls.push(resolve)
      else gitWaiting.set(queue, [resolve])
    })
  }
  const start = Date.now()
  try {
    return await new Promise((resolve, reject) => {
      execFile('git', args, { cwd, timeout: 5000, env: gitReadEnv() }, (err, stdout) => {
        if (err) return reject(err)
        resolve(stdout)
      })
    })
  } finally {
    onRun?.(Date.now() - start)
    const [next] = gitWaiting
    if (next) {
      const [nextQueue, calls] = next
      gitWaiting.delete(nextQueue)
      const takeSlot = calls.shift()!
      if (calls.length > 0) gitWaiting.set(nextQueue, calls)
      takeSlot()
    } else gitRunning--
  }
}

function parseAheadBehind(output: string): AheadBehind {
  const parts = output.trim().split('\t')
  return {
    behind: parseInt(parts[0], 10) || 0,
    ahead: parseInt(parts[1], 10) || 0,
  }
}

/** Parse `git worktree list --porcelain` into structured entries. Each entry is
 *  blank-line separated; the main working tree is the first one git emits. */
function parseWorktreeList(output: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = []
  let path: string | null = null
  let head = ''
  let branch = ''
  let detached = false
  let bare = false

  const flush = () => {
    if (path === null) return
    entries.push({
      path,
      head: head.slice(0, 7),
      branch: bare ? '(bare)' : detached ? '(detached)' : branch.replace(/^refs\/heads\//, '') || '(detached)',
      isPrimary: entries.length === 0,
    })
  }

  for (const line of output.split('\n')) {
    if (line.startsWith('worktree ')) {
      flush()
      path = line.slice('worktree '.length)
      head = ''
      branch = ''
      detached = false
      bare = false
    } else if (line.startsWith('HEAD ')) head = line.slice('HEAD '.length)
    else if (line.startsWith('branch ')) branch = line.slice('branch '.length)
    else if (line === 'detached') detached = true
    else if (line === 'bare') bare = true
  }
  flush()
  return entries
}

/** Each request with `?worktree=` needs the list, so callers share a running read. */
const runningLists = new Map<string, Promise<WorktreeEntry[]>>()

/** List every worktree registered with the repo at `primaryRoot`, including the
 *  primary checkout. Returns [] if git fails (not a repo, etc.). */
export function listRegisteredWorktrees(primaryRoot: string): Promise<WorktreeEntry[]> {
  const running = runningLists.get(primaryRoot)
  if (running) return running
  const list = git(ONCE, primaryRoot, ['worktree', 'list', '--porcelain'])
    .then(parseWorktreeList, () => [])
    .finally(() => { runningLists.delete(primaryRoot) })
  runningLists.set(primaryRoot, list)
  return list
}

function isRegistered(dir: string, registered: Set<string>): boolean {
  try {
    return registered.has(realpathSync(dir))
  } catch {
    return false
  }
}

function inactive(branch: string): WorktreeStatus {
  return { active: false, dirty: false, branch, ahead: 0, behind: 0 }
}

/** Ahead/behind vs main of every local branch, from one git call. Empty when
 *  the repo has no `main`. */
async function branchAheadBehind(primaryRoot: string): Promise<Map<string, AheadBehind>> {
  const counts = new Map<string, AheadBehind>()
  try {
    const out = await git(ONCE, primaryRoot, ['for-each-ref', '--format=%(refname) %(ahead-behind:main)', 'refs/heads'])
    for (const line of out.split('\n')) {
      const [ref, ahead, behind] = line.split(' ')
      if (ref && ahead !== undefined && behind !== undefined) {
        counts.set(ref.replace(/^refs\/heads\//, ''), { ahead: parseInt(ahead, 10) || 0, behind: parseInt(behind, 10) || 0 })
      }
    }
  } catch { /* no main: callers fall back per worktree */ }
  return counts
}

/** The last flag that git gave for each worktree. */
const lastDirty = new Map<string, boolean>()

/** Whether a worktree has changes. When git fails: the last flag, or false. */
async function readDirty(repo: string, absPath: string, onRun?: (ms: number) => void): Promise<boolean> {
  try {
    lastDirty.set(absPath, (await git(repo, absPath, ['status', '--porcelain'], onRun)).trim().length > 0)
  } catch { /* the last flag stays */ }
  return lastDirty.get(absPath) ?? false
}

interface DirtyRead {
  dirty: Promise<boolean>
  /** When the flag expires. Infinity while git still runs, so concurrent callers
   *  share one read. */
  until: number
}
const dirtyReads = new Map<string, DirtyRead>()
/** A flag is reused for this many times what git needed for its batch, so that
 *  the reads of one repo keep git busy for about a tenth of the time, or for more
 *  when a batch is so slow that the age limit comes first. */
const DIRTY_REUSE_FACTOR = 9
/** From the end of the batch. */
const DIRTY_MAX_AGE_MS = 60_000

/** Dirty flags of the worktrees `paths` of `repo`, in order. A failed read
 *  is reused like the others: many reads that time out must not start again each time. */
async function dirtyFlags(repo: string, paths: string[]): Promise<boolean[]> {
  const start = Date.now()
  for (const [path, read] of dirtyReads) if (read.until <= start) dirtyReads.delete(path)

  const batch: DirtyRead[] = []
  let gitMs = 0
  const reads = paths.map((path) => {
    const held = dirtyReads.get(path)
    if (held) return held.dirty
    const read = { dirty: readDirty(repo, path, ms => { gitMs += ms }), until: Infinity }
    dirtyReads.set(path, read)
    batch.push(read)
    return read.dirty
  })
  await Promise.all(batch.map(read => read.dirty))
  const reuseMs = Math.min(gitMs / GIT_CONCURRENCY * DIRTY_REUSE_FACTOR, DIRTY_MAX_AGE_MS)
  const until = Date.now() + reuseMs
  for (const read of batch) read.until = until
  return Promise.all(reads)
}

/** Resolve the working-tree status (dirty + ahead/behind vs main) of a single
 *  registered worktree. The caller guarantees `absPath` is a live worktree.
 *  `branchCounts` (from `branchAheadBehind`) saves the per-worktree rev-list;
 *  a branch not in it (detached HEAD) is counted from the worktree. */
export async function worktreeStatus(
  absPath: string,
  branch: string,
  branchCounts: ReadonlyMap<string, AheadBehind> = new Map(),
  knownDirty?: boolean,
  repo = absPath,
): Promise<WorktreeStatus> {
  const [dirty, aheadBehind] = await Promise.all([
    knownDirty ?? readDirty(repo, absPath),
    branchCounts.get(branch) ?? git(repo, absPath, ['rev-list', '--count', '--left-right', `main...HEAD`])
      .then(parseAheadBehind)
      .catch(() => ({ ahead: 0, behind: 0 })),
  ])
  return { active: true, dirty, branch, ...aheadBehind }
}

/** Status of many live worktrees of one repo, in order. Ahead/behind is always
 *  current; `dirty` is reused, for longer when the repo has many worktrees. */
export async function worktreeStatuses(
  primaryRoot: string,
  worktrees: Array<{ path: string; branch: string }>,
): Promise<WorktreeStatus[]> {
  const [branchCounts, dirty] = await Promise.all([
    branchAheadBehind(primaryRoot),
    dirtyFlags(primaryRoot, worktrees.map(w => w.path)),
  ])
  return Promise.all(worktrees.map((w, i) => worktreeStatus(w.path, w.branch, branchCounts, dirty[i], primaryRoot)))
}

/** Resolve worktree status for a single slug within a project */
export async function getWorktreeStatus(projectPath: string, slug: string): Promise<WorktreeStatus> {
  const dir = worktreePath(projectPath, slug)
  const branch = worktreeBranch(slug)
  if (!existsSync(dir)) return inactive(branch)

  const registered = registeredPaths(await listRegisteredWorktrees(projectPath))
  if (!isRegistered(dir, registered)) return inactive(branch)
  return worktreeStatus(dir, branch)
}

/** Extract the first path segment below a project's resolved worktree container. */
export function extractWorktreeSlug(sessionPath: string, worktreesPath: string): string | undefined {
  const session = sessionPath.replaceAll('\\', '/').replace(/\/+$/, '')
  const worktrees = worktreesPath.replaceAll('\\', '/').replace(/\/+$/, '')
  if (!session.startsWith(`${worktrees}/`)) return undefined
  return session.slice(worktrees.length + 1).split('/')[0] || undefined
}

function registeredPaths(entries: WorktreeEntry[]): Set<string> {
  return new Set(entries.map(e => e.path))
}

/** Batch-resolve worktree statuses for all unique slugs found in tasks.
 *  Calls `git worktree list` once and shares the result across all slugs. */
export async function getWorktreeStatuses(
  projectPath: string,
  tasks: Record<string, { worktree?: string }>,
): Promise<Map<string, WorktreeStatus>> {
  const slugs = new Set<string>()
  for (const task of Object.values(tasks)) {
    if (task.worktree) slugs.add(task.worktree)
  }

  const results = new Map<string, WorktreeStatus>()
  if (slugs.size === 0) return results

  const registered = registeredPaths(await listRegisteredWorktrees(projectPath))
  const live: Array<{ slug: string; path: string; branch: string }> = []
  for (const slug of slugs) {
    const path = worktreePath(projectPath, slug)
    const branch = worktreeBranch(slug)
    if (existsSync(path) && isRegistered(path, registered)) live.push({ slug, path, branch })
    else results.set(slug, inactive(branch))
  }
  const statuses = await worktreeStatuses(projectPath, live)
  live.forEach(({ slug }, i) => results.set(slug, statuses[i]))
  return results
}
