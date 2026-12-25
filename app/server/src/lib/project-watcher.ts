import { watch, existsSync, mkdirSync, readFileSync, realpathSync, type FSWatcher } from 'fs'
import { readFile } from 'fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'path'
import { loadProjects, type Project } from './projects'
import { emitRefresh, type RefreshScope } from './notify'
import { getProjectGitignore, clearGitignoreCache, type PathIgnore } from './gitignore'
import { watchTree, type TreeWatcher } from './tree-watcher'
import { forgetDirty } from './worktree'
import { AGENT_SESSIONS_DIR } from './constants'
import { endReconcilerRest } from './session-reconciler'
import { notifyAttentionSessionChange, notifyAttentionTaskChange } from './attention-runtime'
import { asksDir, ensureYacoHome, projectsFile as yacoProjectsFile, schedulesFile, TASKS_DIR, WORKTREES_DIR } from 'yaco-cli/core/paths'

const DEBOUNCE_MS = 200
const MAX_DEBOUNCE_MS = 1_000
const LATE_SIGNAL_GAP_MS = 5_000
const SESSIONS_DIR_REARM_MS = 1_000
const WATCHER_READY_TIMEOUT_MS = 10_000
export const NO_WATCH_SIGNAL_MS = 30_000

const globalWatchers: FSWatcher[] = []
let sessionsDirRearmTimer: ReturnType<typeof setTimeout> | null = null
const projectWatchers = new Map<string, TreeWatcher>()
const armGeneration = new Map<string, number>()
let armSeq = 0
let noWatchTimer: ReturnType<typeof setInterval> | undefined
const debounceTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; since: number }>()
const projectIgnores = new Map<string, PathIgnore | null>()
const worktreeScopes = new Map<string, Map<string, RefreshScope>>()
const gitHomes = new Map<string, string>()

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const WT = escapeRe(WORKTREES_DIR)
const WORKTREE_SLUG_RE = new RegExp(`^${WT}/[^/]+$`)
const TASK_PATH_RE = new RegExp(`(^|/)${escapeRe(TASKS_DIR)}/(?!.*\\.lock\\.d(/|$))`)

const LINKED_GIT_RE = /^\.git\/worktrees\/([^/]+)\//
/** What a commit, a merge or a rebase moves, in each checkout of the repository. */
const BRANCH_RE = /^\.git\/(HEAD|packed-refs|refs\/heads\/.+|worktrees\/[^/]+\/HEAD)(?<!\.lock)$/

/** A folder that moves away is one change, with no change of its own for what is in it. */
function holds(rel: string, dir: string): boolean {
  return `${dir}/`.startsWith(`${rel}/`)
}

function toRel(projectPath: string, absPath: string): string | null {
  const rel = relative(projectPath, absPath)
  if (!rel || rel.startsWith('..')) return null
  return sep === '/' ? rel : rel.split(sep).join('/')
}

/** `undefined` leaves it to .gitignore. Each git command of an agent writes `index.lock`,
 * so it gives no signal. The tasks do, also in a project that ignores `.yaco/`. The contents of a
 * worktree are only watched when it is open (`ensureWorktreeWatched`). */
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
    if (sub === 'objects' || sub === 'logs') return true
    return gitIdx === 0 ? false : undefined
  }
  if (rel === WORKTREES_DIR || WORKTREE_SLUG_RE.test(rel)) return false
  if (rel.startsWith(`${WORKTREES_DIR}/`)) return true
  if (holds(rel, TASKS_DIR) || TASK_PATH_RE.test(rel)) return false
  return undefined
}

/** A `dir/` pattern needs the type of the entry, so without it only the hard rules decide. */
function makeIgnored(projectPath: string): (absPath: string, isDirectory?: boolean) => boolean {
  return (absPath, isDirectory) => {
    const rel = toRel(projectPath, absPath)
    if (rel === null) return false
    const hard = hardVerdict(rel)
    if (hard !== undefined) return hard
    if (isDirectory === undefined) return false
    const ig = projectIgnores.get(projectPath)
    return !!ig && ig.ignores(isDirectory ? rel + '/' : rel)
  }
}

function routeChange(filename: string): string {
  if (WORKTREE_SLUG_RE.test(filename)) return 'worktrees'
  return filename.startsWith('.git/') ? 'git' : 'filetree'
}

async function scopesOf(root: string): Promise<RefreshScope[]> {
  const projects = (await loadProjects()).filter(({ path }) => {
    if (path === root || gitHomes.get(path) === root) return true
    const rel = toRel(path, root)
    return rel !== null && !rel.startsWith(`${WORKTREES_DIR}/`)
  })
  return [...projects.map(p => ({ project: p.name })), ...worktreeScopes.get(root)?.values() ?? []]
}

async function emitFrom(root: string, channel: string): Promise<void> {
  forgetDirty(root)
  // A commit in a linked worktree changes only the git data, which is in the primary.
  if (channel === 'git') for (const [path, home] of gitHomes) if (home === root) forgetDirty(path)
  emitRefresh(channel, await scopesOf(root).catch(() => []))
}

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

async function gitHomeOf(path: string): Promise<string | null> {
  const link = await readFile(join(path, '.git'), 'utf-8').catch(() => '') // a folder, or no repo
  const gitDir = /^gitdir: (.+)$/m.exec(link)?.[1]
  return gitDir ? /^(.+?)\/\.git\//.exec(resolve(path, gitDir))?.[1] ?? null : null
}

/** A page can show the flags of a worktree that nobody watches. */
async function forgetLinkedDirty(root: string, id: string): Promise<void> {
  const link = await readFile(join(root, '.git/worktrees', id, 'gitdir'), 'utf-8').catch(() => '') // it was removed
  if (link) forgetDirty(dirname(resolve(root, '.git/worktrees', id, link.trim())))
}

const sessionTexts = new Map<string, string>()

/** An agent writes an equal state at each tool call, as a sign of life. Synchronous, so that the
 * reads of two changes cannot end in the wrong order. */
function isEqualState(file: string): boolean {
  let text: string
  try {
    text = readFileSync(join(AGENT_SESSIONS_DIR, file), 'utf-8')
  } catch {
    sessionTexts.delete(file)
    return false
  }
  if (sessionTexts.get(file) === text) return true
  sessionTexts.set(file, text)
  return false
}

/** Of any folder: a session can be in the list of a project because of its parent. */
function signalAgentSessions(): void {
  debouncedEmit('sessions')
  endReconcilerRest()
  notifyAttentionSessionChange()
}

/** Watch the directory, not the file: each change replaces the file by a rename, and a watcher of
 * the file would stay on the old one. */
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

function watchAsks(): void {
  try {
    mkdirSync(asksDir(), { recursive: true, mode: 0o700 })
    const watcher = watch(asksDir(), () => notifyAttentionSessionChange())
    watcher.on('error', (err) => console.warn('[project-watcher] watcher error of the open questions:', err))
    globalWatchers.push(watcher)
  } catch (e) { console.warn('[project-watcher] failed to watch the open questions:', e) }
}

async function watchAgentSessionsDir(): Promise<void> {
  if (!existsSync(AGENT_SESSIONS_DIR)) {
    sessionsDirRearmTimer = setTimeout(() => { void watchAgentSessionsDir() }, SESSIONS_DIR_REARM_MS)
    sessionsDirRearmTimer.unref?.()
    return
  }

  try {
    const watcher = watch(AGENT_SESSIONS_DIR, (_event, filename) => {
      // macOS can leave the name out on a delete.
      const file = filename && String(filename)
      if (!file || (file.endsWith('.json') && !isEqualState(file))) signalAgentSessions()
    })
    watcher.on('error', (err) => {
      console.warn(`[project-watcher] sessions watcher error:`, err)
    })
    globalWatchers.push(watcher)
    signalAgentSessions()
  } catch (e) {
    console.warn(`[project-watcher] failed to watch ${AGENT_SESSIONS_DIR}:`, e)
  }
}

async function awaitWatcherReady(watcher: TreeWatcher): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<void>(resolve => { timer = setTimeout(resolve, WATCHER_READY_TIMEOUT_MS) })
  await Promise.race([watcher.ready, limit])
  clearTimeout(timer)
}

function isWatched(path: string): boolean {
  return projectWatchers.get(path)?.isCurrent() ?? armGeneration.has(path)
}

export async function watchProject(project: Project): Promise<void> {
  const path = project.path
  if (isWatched(path)) return
  closeWatcher(path)
  if (!existsSync(path)) return
  const gen = ++armSeq
  armGeneration.set(path, gen)

  try {
    // Before the watcher: its first walk must skip the ignored folders, or each one costs a watch.
    const [ig, gitHome] = await Promise.all([getProjectGitignore(path).catch(() => null), gitHomeOf(path)])
    if (armGeneration.get(path) !== gen) return
    projectIgnores.set(path, ig)
    if (gitHome) gitHomes.set(path, gitHome)

    const onChange = (absPath: string): void => {
      const filename = toRel(path, absPath)
      if (!filename) return
      const channel = routeChange(filename)

      // A folder that this change unignores gets no watch until the next restart.
      if (filename === '.gitignore') {
        clearGitignoreCache(path)
        void getProjectGitignore(path).then(newIg => {
          if (projectWatchers.has(path)) projectIgnores.set(path, newIg)
        }).catch(() => undefined)
      }

      const currentIg = projectIgnores.get(path)
      if (currentIg && channel === 'filetree' && hardVerdict(filename) !== false && currentIg.ignores(filename)) return

      debouncedEmit(channel, path)
      if (channel === 'filetree') debouncedEmit('git', path)
      if (holds(filename, WORKTREES_DIR)) debouncedEmit('worktrees', path)
      const linked = LINKED_GIT_RE.exec(filename)
      if (linked) void forgetLinkedDirty(path, linked[1])
      if (BRANCH_RE.test(filename)) for (const flags of ['worktrees', 'tasks']) debouncedEmit(flags, path)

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

const lateSignals = new Map<string, { timer: ReturnType<typeof setTimeout>; again: boolean }>()

/** Clients that do not name what they show, as an old page, can close the watches of each other,
 * and each signal makes a page read and set its watch again. The gap bounds that. */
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

/** A change from before the watch gave no signal. Not when the watch failed: the read of the page
 * tries the watch again, and that would never end. */
async function watchLate(path: string): Promise<void> {
  if (isWatched(path)) return
  await watchProject({ name: path, path })
  if (isWatched(path)) await signalLate(path)
}

let registryRun = Promise.resolve()

async function followRegistry(): Promise<void> {
  const paths = new Set((await loadProjects()).map(p => p.path))
  for (const path of projectWatchers.keys()) {
    if (!paths.has(path)) unwatchProject(path)
  }
  for (const path of paths) await watchLate(path)
}

/** Without a watch on each folder a change can give no signal, so all pages of it read again. */
function signalWithoutWatch(): void {
  const unwatched = [...projectWatchers].filter(([, watcher]) => !watcher.isComplete())
  for (const [path] of unwatched) for (const channel of ['filetree', 'git', 'tasks']) void emitFrom(path, channel)
  if (unwatched.length > 0) notifyAttentionTaskChange()
}

const watchedWorktrees: string[] = []
/** Of those that no page shows. One of 14,000 files costs 1,100 inotify watches and 8 MB. */
const MAX_UNSEEN_WORKTREES = 3
const shownScopes = new Map<object, Set<string>>()

function isShown(path: string): boolean {
  const scopes = [...worktreeScopes.get(path)?.keys() ?? []]
  return [...shownScopes.values()].some(shown => scopes.some(scope => shown.has(scope)))
}

const tooManyUnseen = (): string[] => watchedWorktrees.filter(path => !isShown(path)).slice(0, -MAX_UNSEEN_WORKTREES)

async function closeUnseen(): Promise<void> {
  if (tooManyUnseen().length === 0) return
  const registered = new Set((await loadProjects()).map(p => p.path))
  for (const path of tooManyUnseen()) {
    watchedWorktrees.splice(watchedWorktrees.indexOf(path), 1)
    if (!registered.has(path)) unwatchProject(path)
  }
}

const scopeKey = ({ project, worktree }: Required<RefreshScope>): string => JSON.stringify([project, worktree])

/** All that the page shows now. It keeps the watches that these worktrees have, and sets none. */
export function showWorktrees(page: object, shown: Required<RefreshScope>[]): void {
  if (shown.length > 0) shownScopes.set(page, new Set(shown.map(scopeKey)))
  else shownScopes.delete(page)
  void closeUnseen().catch(err => console.warn('[project-watcher] failed to close watches:', err))
}

/** Do not await it on a request path: the first scan is slow. */
export async function ensureWorktreeWatched(path: string, scope: Required<RefreshScope>): Promise<void> {
  const scopes = worktreeScopes.get(path) ?? new Map<string, RefreshScope>()
  worktreeScopes.set(path, scopes.set(scopeKey(scope), scope))
  const at = watchedWorktrees.indexOf(path)
  if (at !== -1) watchedWorktrees.splice(at, 1)
  watchedWorktrees.push(path)

  await closeUnseen()
  // Later requests can have closed it during the wait.
  if (watchedWorktrees.includes(path)) await watchLate(path)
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
  clearGitignoreCache(path) // It keeps a result for each path that was tested.
  gitHomes.delete(path)
}

/** Not when the folder is also an open worktree of another project. */
export function unwatchProject(path: string): void {
  if (watchedWorktrees.includes(path)) return
  closeWatcher(path)
  worktreeScopes.delete(path)
}

export async function startProjectWatchers(projects: Project[]): Promise<void> {
  stopProjectWatchers()

  noWatchTimer = setInterval(signalWithoutWatch, NO_WATCH_SIGNAL_MS)
  noWatchTimer.unref?.()

  watchHomeFile(yacoProjectsFile(), () => {
    debouncedEmit('projects')
    notifyAttentionTaskChange()
    // One run at a time, so that the last one sees the watchers of those before.
    registryRun = registryRun.then(followRegistry)
      .catch(err => { console.warn('[project-watcher] failed to follow projects.json:', err) })
  })
  watchHomeFile(schedulesFile(), () => debouncedEmit('sessions'))
  watchAsks()
  await watchAgentSessionsDir()

  for (const project of projects) {
    await watchProject(project)
  }
}

export function stopProjectWatchers(): void {
  if (sessionsDirRearmTimer) { clearTimeout(sessionsDirRearmTimer); sessionsDirRearmTimer = null }
  for (const w of globalWatchers) w.close()
  globalWatchers.length = 0
  sessionTexts.clear()
  clearInterval(noWatchTimer)
  armGeneration.clear()
  watchedWorktrees.length = 0
  shownScopes.clear()
  for (const w of projectWatchers.values()) w.close()
  projectWatchers.clear()
  for (const { timer } of debounceTimers.values()) clearTimeout(timer)
  debounceTimers.clear()
  for (const { timer } of lateSignals.values()) clearTimeout(timer)
  lateSignals.clear()
  projectIgnores.clear()
  worktreeScopes.clear()
  gitHomes.clear()
}
