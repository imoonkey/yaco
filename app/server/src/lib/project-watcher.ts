import { watch, existsSync, realpathSync, type FSWatcher } from 'fs'
import { readFile, readdir } from 'fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'path'
import type { Ignore } from 'ignore'
import { loadProjects, type Project } from './projects'
import { emitRefresh, type RefreshScope } from './notify'
import { getProjectGitignore, clearGitignoreCache } from './gitignore'
import { watchTree, type TreeWatcher } from './tree-watcher'
import { AGENT_SESSIONS_DIR } from './constants'
import { isPathDescendantOrEqual } from './agent'
import { notifyAttentionSessionChange, notifyAttentionTaskChange } from './attention-runtime'
import { ensureYacoHome, projectsFile as yacoProjectsFile, schedulesFile, TASKS_DIR, WORKTREES_DIR } from 'yaco-cli/core/paths'

const DEBOUNCE_MS = 200
/** The longest time that steady changes can hold back a signal. */
const MAX_DEBOUNCE_MS = 1_000
/** The shortest time between two signals of `signalLate` for one checkout. */
const LATE_SIGNAL_GAP_MS = 5_000
/** How often to retry arming the sessions-dir watcher when the dir is absent at
 *  startup (the agent runtime creates it on first session — without re-arming,
 *  the change-driven engine would have a cold-start blind spot, R3). */
const SESSIONS_DIR_REARM_MS = 1_000
/** Upper bound on waiting for a project's initial scan to complete, so
 *  a slow or pathological tree can never hang server startup. */
const WATCHER_READY_TIMEOUT_MS = 10_000

// Small, high-value global watchers (projects.json, agent sessions dir).
const globalWatchers: FSWatcher[] = []
/** Pending retry to arm the sessions-dir watcher when it was absent at startup. */
let sessionsDirRearmTimer: ReturnType<typeof setTimeout> | null = null
// Per-project recursive watchers, keyed by project path so a project can be
// watched/unwatched incrementally as it is registered/removed at runtime.
const projectWatchers = new Map<string, TreeWatcher>()
// Generation per path whose watcher is mid-arming (gitignore load + initial scan
// in flight). A monotonic token lets a stale in-flight watchProject detect that a
// newer arm (or an unwatch) superseded it, so its `finally` never clears a newer
// arm's flag and a quick unwatch/re-watch can't leave the project unwatched.
const armGeneration = new Map<string, number>()
let armSeq = 0
const debounceTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; since: number }>()
const projectIgnores = new Map<string, Ignore | null>()
/** The pages that show a worktree checkout: checkout path -> `?worktree=` as sent -> scope. */
const worktreeScopes = new Map<string, Map<string, RefreshScope>>()
/** Of a project that is a linked worktree or a submodule: the checkout with its git data. */
const gitHomes = new Map<string, string>()
const sessionPathCache = new Map<string, string>()

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const WT = escapeRe(WORKTREES_DIR)
/** A worktree slug directory: `.yaco/worktrees/<slug>`. */
const WORKTREE_SLUG_RE = new RegExp(`^${WT}/[^/]+$`)
/** A path at or below a slug, capturing the checkout-relative remainder. */
const WORKTREE_PATH_RE = new RegExp(`^${WT}/[^/]+(?:/(.+))?$`)
/** A file or folder of the task graph, in the primary or nested inside a worktree checkout, but
 *  not the lock of a file (`<file>.lock.d`). */
const TASK_PATH_RE = new RegExp(`(^|/)${escapeRe(TASKS_DIR)}/(?!.*\\.lock\\.d(/|$))`)

/** True when `rel` is `dir` or a folder above it. A folder that moves away is one change, with
 *  no change of its own for what is in it. */
function holds(rel: string, dir: string): boolean {
  return `${dir}/`.startsWith(`${rel}/`)
}

/** Ignore patterns — no refresh signal for these */
const IGNORE = [
  /^\.git\/objects\//,
  /^\.git\/logs\//,
  /^\.git\/.*index\.lock$/,
  /node_modules\//,
  /(^|\/)logs\/(traffic|usage)(\/|$)/,
  /\.DS_Store$/,
]

/** Repo-relative POSIX path of `absPath` under `projectPath`, or null when
 *  `absPath` is the project root itself (the watcher can report the root too). */
function toRel(projectPath: string, absPath: string): string | null {
  const rel = relative(projectPath, absPath)
  if (!rel || rel.startsWith('..')) return null
  return sep === '/' ? rel : rel.split(sep).join('/')
}

/** Stat-free prune verdict: `true` prune, `false` force-keep, `undefined` defer
 *  to the gitignore check. `node_modules` and git `objects/`/`logs/` are matched
 *  by path SEGMENT so nested copies (a worktree's own node_modules, a submodule's
 *  .git) are caught at any depth; high-volume runtime log subtrees
 *  (`logs/traffic`, `logs/usage`) are pruned because parent-project watchers cannot
 *  rely on a child repo's `.gitignore`. `.git` metadata (HEAD/index/refs) is kept for
 *  the `git` channel, except transient index locks that git may create while
 *  answering status. The worktree container and each slug directory are force-kept
 *  so the `worktrees` channel still sees a checkout appear or disappear, but
 *  everything BELOW a slug is pruned — worktree contents are watched on demand
 *  (see `ensureWorktreeWatched`), so only the checkouts actually open in the UI
 *  cost watches instead of all of them. */
export function hardVerdict(rel: string): boolean | undefined {
  const segs = rel.split('/')
  if (segs.includes('node_modules')) return true
  for (let i = 0; i < segs.length - 1; i++) {
    if (segs[i] === 'logs' && (segs[i + 1] === 'traffic' || segs[i + 1] === 'usage')) return true
  }
  if (rel.endsWith('.DS_Store')) return true
  const gitIdx = segs.indexOf('.git')
  if (gitIdx !== -1) {
    const sub = segs[gitIdx + 1]
    if (segs[segs.length - 1] === 'index.lock') return true
    return sub === 'objects' || sub === 'logs'
  }
  if (rel === WORKTREES_DIR || WORKTREE_SLUG_RE.test(rel)) return false
  if (rel.startsWith(`${WORKTREES_DIR}/`)) return true
  return undefined
}

/** Map a worktree path back to the repo-relative path used by root gitignore
 * rules. The worktree container itself has no canonical counterpart and must
 * stay visible so its nested source paths can be watched. */
export function canonicalIgnorePath(rel: string): string | null {
  if (rel === WORKTREES_DIR) return null
  const match = WORKTREE_PATH_RE.exec(rel)
  if (!match) return rel
  return match[1] ?? null
}

/** The `ignored` predicate of the tree watcher: `node_modules`, git internals and each
 *  gitignored tree (build output, logs, data dumps) get no watch at all.
 *
 *  Gitignore rules need the type of the entry (a `dir/` pattern and a `!dir/` negation only
 *  resolve with a trailing slash), so without it only the hard rules decide. */
function makeIgnored(projectPath: string): (absPath: string, isDirectory?: boolean) => boolean {
  return (absPath, isDirectory) => {
    const rel = toRel(projectPath, absPath)
    if (rel === null) return false // the project root — always walk it
    const hard = hardVerdict(rel)
    if (hard !== undefined) return hard
    if (isDirectory === undefined) return false
    const ignorePath = canonicalIgnorePath(rel)
    if (ignorePath === null) return false
    const ig = projectIgnores.get(projectPath)
    return !!ig && ig.ignores(isDirectory ? ignorePath + '/' : ignorePath)
  }
}

/** Route a filename to a refresh channel */
function routeChange(filename: string): string | null {
  if (IGNORE.some(re => re.test(filename))) return null

  if (WORKTREE_SLUG_RE.test(filename)) return 'worktrees'
  if (filename.startsWith(`${WORKTREES_DIR}/`)) return 'filetree'
  if (/^\.git\//.test(filename)) return 'git'

  return 'filetree'
}

/** What a change in the checkout at `root` is about. Empty when nothing claims it, and the
 *  signal is then for all. */
async function scopesOf(root: string): Promise<RefreshScope[]> {
  const projects = (await loadProjects()).filter(({ path }) => {
    if (path === root || gitHomes.get(path) === root) return true
    // `root` in a project that can ignore it, and then has no watch of its own there.
    const rel = toRel(path, root)
    return rel !== null && !rel.startsWith(`${WORKTREES_DIR}/`)
  })
  return [...projects.map(p => ({ project: p.name })), ...worktreeScopes.get(root)?.values() ?? []]
}

async function emitFrom(root: string, channel: string): Promise<void> {
  emitRefresh(channel, await scopesOf(root).catch(() => []))
}

/** `root` is the watched checkout that changed; without it the signal is for all projects. */
function debouncedEmit(channel: string, root?: string): void {
  const key = JSON.stringify([channel, root])
  const existing = debounceTimers.get(key)
  if (existing) clearTimeout(existing.timer)
  const now = performance.now()
  const since = existing?.since ?? now
  const timer = setTimeout(() => {
    debounceTimers.delete(key)
    if (root === undefined) emitRefresh(channel)
    else void emitFrom(root, channel)
  }, Math.max(0, Math.min(DEBOUNCE_MS, since + MAX_DEBOUNCE_MS - now)))
  debounceTimers.set(key, { timer, since })
}

/** The checkout that holds the git data of `path`, or null when that is `path` itself. */
async function gitHomeOf(path: string): Promise<string | null> {
  const link = await readFile(join(path, '.git'), 'utf-8').catch(() => '') // a folder, or no repo
  const gitDir = /^gitdir: (.+)$/m.exec(link)?.[1]
  return gitDir ? /^(.+?)\/\.git\//.exec(resolve(path, gitDir))?.[1] ?? null : null
}

async function readSessionPath(stateFile: string): Promise<string | null> {
  try {
    const raw = await readFile(stateFile, 'utf-8')
    const state = JSON.parse(raw) as { sessionPath?: unknown }
    return typeof state.sessionPath === 'string' && state.sessionPath
      ? state.sessionPath
      : null
  } catch {
    return null
  }
}

async function primeSessionPathCache(): Promise<void> {
  sessionPathCache.clear()

  let files: string[]
  try {
    files = (await readdir(AGENT_SESSIONS_DIR)).filter(name => name.endsWith('.json'))
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      console.warn('[project-watcher] failed to prime agent session cache:', e)
    }
    return
  }

  await Promise.all(files.map(async (file) => {
    const sessionPath = await readSessionPath(join(AGENT_SESSIONS_DIR, file))
    if (sessionPath) sessionPathCache.set(file, sessionPath)
  }))
}

async function handleGlobalSessionChange(filename: string): Promise<void> {
  if (!filename.endsWith('.json')) return

  const stateFile = join(AGENT_SESSIONS_DIR, filename)
  const currentSessionPath = await readSessionPath(stateFile)
  const previousSessionPath = sessionPathCache.get(filename) ?? null

  if (currentSessionPath) {
    sessionPathCache.set(filename, currentSessionPath)
  } else {
    sessionPathCache.delete(filename)
  }

  const sessionPath = currentSessionPath ?? previousSessionPath
  if (!sessionPath) return

  const projects = await loadProjects()
  if (projects.some(project => isPathDescendantOrEqual(sessionPath, project.path))) {
    debouncedEmit('sessions')
    // Change-driven attention: a session state-file write may be a status edge
    // (idle/blocked/crashed). The engine debounces + projects + pushes.
    notifyAttentionSessionChange()
  }
}

/** Call `onChange` when a file of YACO_HOME changes, also through the CLI. Watch the
 *  directory, not the file: each change replaces the file by a rename, and a watcher of the
 *  file would stay on the old one. */
function watchHomeFile(path: string, onChange: () => void): void {
  try {
    ensureYacoHome()
    const file = existsSync(path) ? realpathSync(path) : path
    const name = basename(file)
    const watcher = watch(dirname(file), (_event, filename) => {
      // macOS can leave the name out.
      if (!filename || String(filename) === name) onChange()
    })
    watcher.on('error', (err) => {
      console.warn(`[project-watcher] watcher error of ${path}:`, err)
    })
    globalWatchers.push(watcher)
  } catch (e) { console.warn(`[project-watcher] failed to watch ${path}:`, e) }
}

async function watchAgentSessionsDir(): Promise<void> {
  if (!existsSync(AGENT_SESSIONS_DIR)) {
    // The agent runtime creates the sessions dir on the first session. Without
    // re-arming, a server started before any agent ran would never watch it and
    // the change-driven engine would miss every first write (R3 blind spot).
    // Poll until the dir appears, then arm the real watcher.
    sessionsDirRearmTimer = setTimeout(() => { void watchAgentSessionsDir() }, SESSIONS_DIR_REARM_MS)
    sessionsDirRearmTimer.unref?.()
    return
  }

  if (sessionsDirRearmTimer) { clearTimeout(sessionsDirRearmTimer); sessionsDirRearmTimer = null }
  const wasPrimed = sessionPathCache.size > 0
  await primeSessionPathCache()
  try {
    const watcher = watch(AGENT_SESSIONS_DIR, (_event, filename) => {
      if (!filename) {
        // macOS FSEvents may deliver null filename on deletion — emit blanket refresh
        debouncedEmit('sessions')
        notifyAttentionSessionChange()
        return
      }
      void handleGlobalSessionChange(String(filename)).catch(err => {
        console.warn(`[project-watcher] failed to handle agent session change ${String(filename)}:`, err)
      })
    })
    watcher.on('error', (err) => {
      console.warn(`[project-watcher] sessions watcher error:`, err)
    })
    globalWatchers.push(watcher)
    // A dir armed late (created after startup) may already hold sessions written
    // before fs.watch attached — those writes won't fire an event. Kick a refresh
    // + engine recompute so they aren't missed (the cold-start blind spot, R3).
    if (!wasPrimed && sessionPathCache.size > 0) {
      debouncedEmit('sessions')
      notifyAttentionSessionChange()
    }
  } catch (e) {
    console.warn(`[project-watcher] failed to watch ${AGENT_SESSIONS_DIR}:`, e)
  }
}

/** Wait for the initial scan, so that callers can rely on later writes, but not longer than
 *  the limit: a slow tree must not hold the start of the server. */
async function awaitWatcherReady(watcher: TreeWatcher): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<void>(resolve => { timer = setTimeout(resolve, WATCHER_READY_TIMEOUT_MS) })
  await Promise.race([watcher.ready, limit])
  clearTimeout(timer)
}

/** False also for a watcher whose root was replaced or got no watch. */
function isWatched(path: string): boolean {
  return projectWatchers.get(path)?.isCurrent() ?? armGeneration.has(path)
}

/** Start a pruned recursive watcher for a single project (idempotent per path).
 *  Lets a project registered at runtime get live file-tree/git SSE without a
 *  server restart. The project's gitignore is loaded BEFORE the watcher is
 *  created so its `ignored` predicate can prune gitignored + heavy dirs
 *  during the initial walk — they never consume an inotify watch. Resolves only
 *  after the initial scan completes, so callers can rely on later writes firing. */
export async function watchProject(project: Project): Promise<void> {
  const path = project.path
  if (isWatched(path)) return
  closeWatcher(path)
  if (!existsSync(path)) return
  const gen = ++armSeq
  armGeneration.set(path, gen)

  try {
    // Load the gitignore first so the `ignored` predicate prunes from the very
    // first walk. A failed load → no gitignore filtering (heavy hard-coded dirs
    // are still pruned), never a missed watch.
    const [ig, gitHome] = await Promise.all([getProjectGitignore(path).catch(() => null), gitHomeOf(path)])
    // Superseded by a newer arm / unwatch, or already watching, while we awaited.
    if (armGeneration.get(path) !== gen || projectWatchers.has(path)) return
    projectIgnores.set(path, ig)
    if (gitHome) gitHomes.set(path, gitHome)

    const onChange = (absPath: string): void => {
      const filename = toRel(path, absPath)
      if (!filename) return
      const channel = routeChange(filename)
      if (!channel) return

      // Reload gitignore when .gitignore itself changes (affects future pruning
      // decisions + the event filter below). Note: already-pruned dirs that a
      // change unignores are not retroactively watched until the next restart.
      if (filename === '.gitignore') {
        clearGitignoreCache(path)
        void getProjectGitignore(path).then(newIg => {
          if (projectWatchers.has(path)) projectIgnores.set(path, newIg)
        }).catch(() => undefined)
      }

      // Defense in depth: a gitignored file inside a watched dir still gets no SSE.
      const currentIg = projectIgnores.get(path)
      if (currentIg && channel === 'filetree' && currentIg.ignores(filename)) return

      debouncedEmit(channel, path)
      if (channel === 'filetree') debouncedEmit('git', path)
      if (holds(filename, WORKTREES_DIR)) debouncedEmit('worktrees', path)

      // Task-graph writes get a dedicated 'tasks' channel so the Task Graph view
      // refreshes on task edits only — not on every unrelated file write, which
      // would refetch the full task payload and rebuild the whole graph. It also
      // wakes the change-driven attention engine (a write may be a task_done /
      // task_blocked state edge). .yaco/plan/tasks/** is not gitignored, so both fire
      // regardless of the ignore check above.
      if (TASK_PATH_RE.test(filename) || holds(filename, TASKS_DIR)) {
        debouncedEmit('tasks', path)
        notifyAttentionTaskChange()
      }
    }

    const watcher = watchTree(path, {
      ignored: makeIgnored(path),
      onChange,
      onError: err => console.warn(`[project-watcher] watcher error for ${path}:`, err),
    })
    projectWatchers.set(path, watcher)
    await awaitWatcherReady(watcher)
  } finally {
    if (armGeneration.get(path) === gen) armGeneration.delete(path)
  }
}

/** The checkouts with a late signal in the last LATE_SIGNAL_GAP_MS. `again`: send one at the end. */
const lateSignals = new Map<string, { timer: ReturnType<typeof setTimeout>; again: boolean }>()

/** Pages with more worktrees than MAX_WATCHED_WORKTREES close the watches of each other, and
 *  each signal makes a page read and set its watch again. The gap bounds that. */
async function signalLate(path: string): Promise<void> {
  const last = lateSignals.get(path)
  if (last) {
    last.again = true
    return
  }
  const timer = setTimeout(() => {
    const again = lateSignals.get(path)?.again
    lateSignals.delete(path)
    if (again && isWatched(path)) void signalLate(path)
  }, LATE_SIGNAL_GAP_MS)
  timer.unref?.()
  lateSignals.set(path, { timer, again: false })
  await emitFrom(path, 'filetree')
  await emitFrom(path, 'git')
}

/** Watch a checkout that a page can already show: a change from before the watch gave no
 *  signal, so the page reads once more. Not when the watch failed: the read of the page
 *  tries the watch again, and that would never end. */
async function watchLate(path: string): Promise<void> {
  if (isWatched(path)) return
  await watchProject({ name: path, path })
  if (isWatched(path)) await signalLate(path)
}

let registryRun = Promise.resolve()

/** Watch exactly the projects in the registry, and the worktrees on screen. */
async function followRegistry(): Promise<void> {
  const paths = new Set((await loadProjects()).map(p => p.path))
  for (const path of projectWatchers.keys()) {
    if (!paths.has(path) && !watchedWorktrees.includes(path)) unwatchProject(path)
  }
  for (const path of paths) await watchLate(path)
}

/** Worktree checkouts holding an on-demand watcher, least-recently-used first. */
const watchedWorktrees: string[] = []
/** How many worktree checkouts may hold a watcher at once. A checkout is a full
 *  copy of the repo, so this is the cap on what worktrees cost in inotify watches
 *  and memory regardless of how many exist on disk. */
const MAX_WATCHED_WORKTREES = 3

/** Arm a watcher for a worktree checkout the UI is actually viewing, evicting the
 *  least-recently-used one past the cap. Parent project watchers prune
 *  `.yaco/worktrees/<slug>/**`, so this is what gives a worktree live filetree/git SSE.
 *  `scope` names the page: its signals carry the worktree exactly as the page sent it.
 *  Fire-and-forget: callers must not await the initial scan on a request path. */
export async function ensureWorktreeWatched(path: string, scope: Required<RefreshScope>): Promise<void> {
  const scopes = worktreeScopes.get(path) ?? new Map<string, RefreshScope>()
  worktreeScopes.set(path, scopes.set(JSON.stringify(scope), scope))
  const at = watchedWorktrees.indexOf(path)
  if (at !== -1) watchedWorktrees.splice(at, 1)
  watchedWorktrees.push(path)

  while (watchedWorktrees.length > MAX_WATCHED_WORKTREES) {
    const evicted = watchedWorktrees.shift()
    // A registered project sharing this path owns its own watcher for the whole
    // session — evicting it would silently kill that project's SSE.
    if (evicted && !(await loadProjects()).some(p => p.path === evicted)) {
      unwatchProject(evicted)
    }
  }

  await watchLate(path)
}

export function __watchedWorktreesForTests(): string[] {
  return [...watchedWorktrees]
}

function closeWatcher(path: string): void {
  armGeneration.delete(path) // abort an in-flight arm
  const watcher = projectWatchers.get(path)
  if (watcher) {
    watcher.close()
    projectWatchers.delete(path)
  }
  projectIgnores.delete(path)
  gitHomes.delete(path)
}

/** Stop watching a single project (e.g. when it is removed from the registry). */
export function unwatchProject(path: string): void {
  closeWatcher(path)
  worktreeScopes.delete(path)
}

/** Start pruned recursive watchers for each project */
export async function startProjectWatchers(projects: Project[]): Promise<void> {
  stopProjectWatchers()

  // Register small, high-value global watchers before per-project watchers.
  watchHomeFile(yacoProjectsFile(), () => {
    debouncedEmit('projects')
    // One run at a time, so that the last one sees the watchers of those before.
    registryRun = registryRun.then(followRegistry)
      .catch(err => { console.warn('[project-watcher] failed to follow projects.json:', err) })
  })
  // The list of schedules refreshes with the sessions that they start.
  watchHomeFile(schedulesFile(), () => debouncedEmit('sessions'))
  await watchAgentSessionsDir()

  for (const project of projects) {
    await watchProject(project)
  }
}

export function stopProjectWatchers(): void {
  if (sessionsDirRearmTimer) { clearTimeout(sessionsDirRearmTimer); sessionsDirRearmTimer = null }
  for (const w of globalWatchers) w.close()
  globalWatchers.length = 0
  armGeneration.clear()
  watchedWorktrees.length = 0
  for (const w of projectWatchers.values()) w.close()
  projectWatchers.clear()
  for (const { timer } of debounceTimers.values()) clearTimeout(timer)
  debounceTimers.clear()
  for (const { timer } of lateSignals.values()) clearTimeout(timer)
  lateSignals.clear()
  projectIgnores.clear()
  worktreeScopes.clear()
  gitHomes.clear()
  sessionPathCache.clear()
}
