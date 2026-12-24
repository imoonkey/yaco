import { realpathSync } from 'fs'
import type { ExecFileException } from 'child_process'
import { worktreePath, worktreeBranch } from 'yaco-cli/core/worktree'
import { readGit } from './read-git'
import { shareRunning } from './share-running'

export interface WorktreeStatus {
  active: boolean
  dirty: boolean
  branch: string
  ahead: number
  behind: number
}

export interface WorktreeEntry {
  path: string
  branch: string     // "task/foo" | "(detached)" | "(bare)"
  head: string       // "" for a bare entry
  isPrimary: boolean // git always lists it first
}

export interface AheadBehind {
  ahead: number
  behind: number
}

// Each spawn blocks the event loop while the kernel copies this large process.
const GIT_CONCURRENCY = 4
let gitRunning = 0
/** The queues take turns, the first one is next. */
const gitWaiting = new Map<string, Array<() => void>>()

/** The queue of the calls that are made once for each request. */
const ONCE = ''

/** `queue` is the repo for a call that is made for each of its worktrees. `onRun` gets the run
 * time of git, without the wait for the slot. */
async function git(queue: string, cwd: string, args: string[], onRun?: (ms: number) => void): Promise<string> {
  if (gitRunning < GIT_CONCURRENCY) gitRunning++
  else {
    await new Promise<void>(resolve => { // the call that ended hands its slot over
      const calls = gitWaiting.get(queue)
      if (calls) calls.push(resolve)
      else gitWaiting.set(queue, [resolve])
    })
  }
  try {
    const { stdout, error, ms } = await readGit(cwd, args)
    onRun?.(ms)
    if (error) throw error
    return stdout
  } finally {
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

const lastLists = new Map<string, WorktreeEntry[]>()

async function readWorktreeList(primaryRoot: string): Promise<WorktreeEntry[]> {
  try {
    const entries = parseWorktreeList(await git(ONCE, primaryRoot, ['worktree', 'list', '--porcelain']))
    lastLists.set(primaryRoot, entries)
    return entries
  } catch (e) {
    if (!(e as ExecFileException).killed) {
      lastLists.delete(primaryRoot)
      return []
    }
    const last = lastLists.get(primaryRoot)
    if (!last) throw e
    return last
  }
}

/** Returns [] when git fails. When git does not answer in time: the last list, or an error. */
export function listRegisteredWorktrees(primaryRoot: string): Promise<WorktreeEntry[]> {
  return shareRunning(runningLists, primaryRoot, () => readWorktreeList(primaryRoot))
}

function isRegistered(dir: string, registered: Set<string>): boolean {
  try {
    return registered.has(realpathSync(dir))
  } catch {
    return false
  }
}

/** Empty when the repo has no `main`, or git does not answer in time. */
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
  } catch { /* callers fall back per worktree */ }
  return counts
}

const lastCounts = new Map<string, AheadBehind>()

/** When git does not answer in time: the last counts, or 0. */
async function readAheadBehind(repo: string, absPath: string): Promise<AheadBehind> {
  try {
    return parseAheadBehind(await git(repo, absPath, ['rev-list', '--count', '--left-right', 'main...HEAD']))
  } catch (e) {
    return ((e as ExecFileException).killed && lastCounts.get(absPath)) || { ahead: 0, behind: 0 }
  }
}

const lastDirty = new Map<string, boolean>()

/** When git fails: the last flag, or false. */
async function readDirty(repo: string, absPath: string, onRun?: (ms: number) => void): Promise<boolean> {
  try {
    lastDirty.set(absPath, (await git(repo, absPath, ['status', '--porcelain'], onRun)).trim().length > 0)
  } catch { /* the last flag stays */ }
  return lastDirty.get(absPath) ?? false
}

interface DirtyRead {
  dirty: Promise<boolean>
  /** Infinity while git still runs, so that callers share one read. */
  until: number
}
const dirtyReads = new Map<string, DirtyRead>()
/** Times the run time of the batch, so that the reads of one repo keep git busy for about a tenth
 * of the time, or more when DIRTY_MAX_AGE_MS comes first. */
const DIRTY_REUSE_FACTOR = 9
/** From the end of the batch. */
const DIRTY_MAX_AGE_MS = 60_000

/** A failed read is reused like the others: many reads that time out must not start again each
 * time. */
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

/** Ahead/behind is always current; `dirty` can be old, more so when the repo has many worktrees. */
export async function worktreeStatuses(
  primaryRoot: string,
  worktrees: Array<{ path: string; branch: string }>,
): Promise<WorktreeStatus[]> {
  const [branchCounts, dirty] = await Promise.all([
    branchAheadBehind(primaryRoot),
    dirtyFlags(primaryRoot, worktrees.map(w => w.path)),
  ])
  return Promise.all(worktrees.map(async ({ path, branch }, i) => {
    // A detached HEAD is no local branch: count from the worktree.
    const aheadBehind = branchCounts.get(branch) ?? await readAheadBehind(primaryRoot, path)
    lastCounts.set(path, aheadBehind)
    return { active: true, dirty: dirty[i], branch, ...aheadBehind }
  }))
}

export function extractWorktreeSlug(sessionPath: string, worktreesPath: string): string | undefined {
  const session = sessionPath.replaceAll('\\', '/').replace(/\/+$/, '')
  const worktrees = worktreesPath.replaceAll('\\', '/').replace(/\/+$/, '')
  if (!session.startsWith(`${worktrees}/`)) return undefined
  return session.slice(worktrees.length + 1).split('/')[0] || undefined
}

/** Without a list there is no status. */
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

  const entries = await listRegisteredWorktrees(projectPath).catch((e: unknown) => {
    console.warn(`[worktree] no list of ${projectPath}:`, e)
    return null
  })
  if (!entries) return results
  const registered = new Set(entries.map(e => e.path))
  const live: Array<{ slug: string; path: string; branch: string }> = []
  for (const slug of slugs) {
    const path = worktreePath(projectPath, slug)
    const branch = worktreeBranch(slug)
    if (isRegistered(path, registered)) live.push({ slug, path, branch })
    else results.set(slug, { active: false, dirty: false, branch, ahead: 0, behind: 0 })
  }
  const statuses = await worktreeStatuses(projectPath, live)
  live.forEach(({ slug }, i) => results.set(slug, statuses[i]))
  return results
}
