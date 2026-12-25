import { Hono, type Context } from 'hono'
import { existsSync } from 'fs'
import { readFile, realpath } from 'fs/promises'
import { BASE_FILE } from 'yaco-cli/core/worktree'
import { join, dirname, basename, relative, resolve, sep } from 'path'
import { readGit, type GitRead } from '../lib/read-git'
import { editorText } from '../lib/line-ends'
import { argumentName, diskNames, indexName } from '../lib/disk-names'
import { fail } from '../lib/response'
import { shareNext, type Runs } from '../lib/share-running'
import { getColocatedRepos } from '../lib/colocatedRepos'
import { withProject, type ProjectEnv } from '../middleware/project'

export interface GitChange {
  path: string
  /** U: git does not have it. C: a merge or a rebase stopped at it. */
  status: 'M' | 'A' | 'D' | 'U' | 'C'
  /** The old path of a renamed file. */
  from?: string
}

interface GitOutput { stdout: string; ok: boolean; code?: number | string; timedOut?: boolean }

async function git(cwd: string, args: string[]): Promise<GitOutput> {
  let read: GitRead
  try {
    read = await readGit(cwd, args)
  } catch {
    return { stdout: '', ok: false, code: 128 } // The answer of git without a repository.
  }
  const { stdout, error } = read
  return { stdout, ok: !error, code: error?.code ?? undefined, timedOut: error?.killed }
}

function parseStatus(xy: string): GitChange['status'] {
  if (xy === '??') return 'U'
  if (xy.includes('U') || xy === 'AA' || xy === 'DD') return 'C'
  if (xy[0] === 'A') return 'A'
  if (xy[0] === 'D' || xy[1] === 'D') return 'D'
  return 'M'
}

function unsafeFilePath(filePath: string): boolean {
  return filePath.split('/').includes('..') || filePath.startsWith('/')
}

/** Git reads an argument with a leading dash as an option (`--output=<file>` writes a file). No
 * ref name can start with one. */
function unsafeRef(ref: string): boolean {
  return ref.startsWith('-')
}

/** What the picker of the page offers beside the refs. It has a space, so no ref has this name. */
const WORKING_TREE = 'Working Tree'

/** `git init` still makes `master` unless its config says another name. The short name of git is
 * `heads/main` when a tag is named `main` too, because `main` is then the tag. */
async function defaultBase(cwd: string): Promise<string> {
  const baseFile = (await git(cwd, ['rev-parse', '--git-path', BASE_FILE])).stdout.trim()
  const began = (await readFile(resolve(cwd, baseFile), 'utf-8').catch(() => '')).trim()
  const known = [...(began ? [`refs/heads/${began}`, `refs/remotes/origin/${began}`] : []), 'refs/heads/main', 'refs/remotes/origin/main', 'refs/heads/master']
  const { stdout } = await git(cwd, ['for-each-ref', '--format=%(refname) %(refname:short)', ...known])
  const names = new Map(stdout.split('\n').map(line => line.split(' ') as [string, string]))
  return known.map(ref => names.get(ref)).find(Boolean) ?? 'main'
}

/** From the commit where the two parted: a base that moved on is no change of the branch. Null when
 * git did not find out. */
async function compareRange(cwd: string, base: string, compare: string): Promise<string[] | null> {
  if (base === WORKING_TREE) return compare === WORKING_TREE ? ['HEAD', 'HEAD'] : ['-R', compare]
  const head = compare === WORKING_TREE ? 'HEAD' : compare
  const mergeBase = await git(cwd, ['merge-base', base, head])
  // 1: no common commit. 128: a bad ref, which the diff then reports.
  if (!mergeBase.ok && mergeBase.code !== 1 && mergeBase.code !== 128) return null
  const from = mergeBase.stdout.trim() || base
  return compare === WORKING_TREE ? [from] : [from, compare]
}

/** Above it, as for a cache that `.gitignore` does not have, a new folder is one entry. */
const MAX_UNTRACKED = 500

/** `git diff` does not know them, and `git status` gives a new folder as one entry. */
async function untrackedFiles(cwd: string, path = '.'): Promise<string[] | null> {
  const list = async (...flags: string[]) => {
    const { stdout, ok } = await git(cwd, ['ls-files', '-z', '--others', '--exclude-standard', ...flags, '--', path])
    return ok ? stdout.split('\0').filter(Boolean) : null
  }
  const files = await list()
  if (files && files.length > MAX_UNTRACKED) return list('--directory', '--no-empty-directory')
  return files && files.filter(file => !file.endsWith('/')) // A repository inside this one.
}

const NO_ANSWER = 'git did not answer in time'

function compareFailed(c: Context, { code, timedOut }: GitOutput, base: string, compare: string) {
  if (timedOut) return fail(c, 500, NO_ANSWER)
  if (code === 129) return fail(c, 400, 'not a git repository') // `git diff` then shows its usage.
  if (code === 128) return fail(c, 400, `git cannot compare ${base} with ${compare}`)
  return fail(c, 500, 'git diff failed')
}

interface FileRepo { cwd: string; relPath: string }

async function colocatedFileRepo(projectPath: string, filePath: string): Promise<FileRepo | null> {
  const repo = (await getColocatedRepos(projectPath)).find((r) => filePath.startsWith(`${r}/`))
  return repo ? { cwd: join(projectPath, repo), relPath: filePath.slice(repo.length + 1) } : null
}

async function escapesProjectTree(projectPath: string, absPath: string): Promise<boolean> {
  let base: string
  try {
    base = await realpath(projectPath)
  } catch {
    return false
  }
  let target = absPath
  while (!existsSync(target) && dirname(target) !== target) target = dirname(target)
  let real: string
  try {
    real = await realpath(target)
  } catch {
    return false
  }
  return real !== base && !real.startsWith(base + sep)
}

/** The page shows the target of a symlink, but `git show HEAD:<symlink>` gives only the link
 * text, so the diff must be against the real file. */
async function resolveBaseline(projectPath: string, filePath: string): Promise<FileRepo> {
  const colocated = await colocatedFileRepo(projectPath, filePath)
  if (colocated) return colocated
  const absPath = join(projectPath, filePath)
  if (!existsSync(absPath)) return { cwd: projectPath, relPath: filePath }
  const real = await realpath(absPath)
  return { cwd: dirname(real), relPath: basename(real) }
}

/** For a file that git knows under another case than the disk has. */
async function indexedFileRepo({ cwd, relPath }: FileRepo): Promise<FileRepo | null> {
  const real = await realpath(cwd).catch(() => cwd)
  const root = repoRoot(real)
  const name = root && await indexName(root, join(relative(root, real), relPath))
  return name ? { cwd: root, relPath: name } : null
}

function parseShortstat(output: string): { added: number; deleted: number } {
  const added = output.match(/(\d+) insertion/)
  const deleted = output.match(/(\d+) deletion/)
  return { added: added ? Number(added[1]) : 0, deleted: deleted ? Number(deleted[1]) : 0 }
}

/** The key has the checkout, so that a worktree never gets the snapshot of the primary. */
const gitSnapshots = new Map<string, GitChange[]>()

const refsCache = new Map<string, { data: RefsResult; ts: number }>()
const REFS_CACHE_TTL_MS = 5_000

interface RefsResult {
  branches: string[]
  tags: string[]
  recentCommits: { hash: string; subject: string; date: string; author: string }[]
}

/** A change can be the reason of a request, so the answer comes from a run that started after it. */
const statusRuns: Runs<Awaited<ReturnType<typeof resolveStatus>>> = new Map()

const app = new Hono<ProjectEnv>()

app.get('/:project/refs', withProject, async (c) => {
  const proj = c.var.project
  const cached = refsCache.get(proj.path)
  if (cached && Date.now() - cached.ts < REFS_CACHE_TTL_MS) {
    return c.json(cached.data)
  }

  const [branchOut, tagOut, logOut] = await Promise.all([
    git(proj.path, ['branch', '-a', '--format=%(refname:short)']),
    git(proj.path, ['tag', '--sort=-creatordate']),
    git(proj.path, ['log', '-500', '--format=%h\t%ci\t%an\t%s']),
  ])

  if (branchOut.timedOut || tagOut.timedOut || logOut.timedOut) {
    return cached ? c.json(cached.data) : fail(c, 500, 'git did not answer in time')
  }

  const branches = branchOut.ok ? branchOut.stdout.split('\n').filter(Boolean) : []
  const tags = tagOut.ok ? tagOut.stdout.split('\n').filter(Boolean).slice(0, 50) : []
  const recentCommits = logOut.ok
    ? logOut.stdout.split('\n').filter(Boolean).map(line => {
        const parts = line.split('\t')
        return { hash: parts[0], date: parts[1], author: parts[2], subject: parts[3] ?? '' }
      })
    : []

  const data: RefsResult = { branches, tags, recentCommits }
  const now = Date.now()
  for (const [path, { ts }] of refsCache) if (now - ts >= REFS_CACHE_TTL_MS) refsCache.delete(path)
  refsCache.set(proj.path, { data, ts: now })
  return c.json(data)
})

interface RepoStatus {
  prefix: string
  changes: GitChange[]
  fresh: boolean
  stats?: { added: number; deleted: number }
}

async function resolveRepoStatus(projectPath: string, prefix: string): Promise<RepoStatus> {
  const cwd = prefix === '' ? projectPath : join(projectPath, prefix.slice(0, -1))
  const key = `${projectPath}\0${prefix}`

  const [result, statResult, folder] = await Promise.all([
    git(cwd, ['status', '--porcelain', '-z', '--', '.']),
    git(cwd, ['diff', 'HEAD', '--shortstat', '--', '.']),
    folderInRepo(cwd),
  ])

  if (!result.ok) {
    return { prefix, changes: gitSnapshots.get(key) ?? [], fresh: false }
  }

  // By count and not by length: git can give the folder in another Unicode form than the disk.
  const depth = folder.split('/').length - 1
  const inFolder = (path: string) => path.split('/').slice(depth).join('/')
  const isInFolder = (path: string) => path.normalize('NFC').startsWith(folder.normalize('NFC'))
  const all = result.stdout.split('\0').filter(Boolean)
  const newFiles = all.some(entry => entry.startsWith('?? ') && entry.endsWith('/')) ? await untrackedFiles(cwd) : null
  // A folder with only repositories in it, such as worktrees, stays one entry.
  const isListed = (entry: string) => entry.startsWith('?? ') && !!newFiles?.some(file => file.startsWith(inFolder(entry.substring(3))))
  const entries = all.filter(entry => !isListed(entry))
  const found: GitChange[] = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const xy = entry.substring(0, 2)
    const old = /[RC]/.test(xy) ? entries[++i] : undefined
    const from = xy.includes('R') && old !== undefined && isInFolder(old) ? prefix + inFolder(old) : undefined
    found.push({ path: inFolder(entry.substring(3)), status: parseStatus(xy), ...(from && { from }) })
  }
  for (const path of newFiles ?? []) found.push({ path, status: 'U' })
  const names = await diskNames(cwd, found.map(({ path }) => path))
  const changes = found.map((change, i): GitChange => ({ ...change, path: prefix + names[i] }))

  gitSnapshots.set(key, changes)
  const stats = statResult.ok ? parseShortstat(statResult.stdout) : { added: 0, deleted: 0 }
  return { prefix, changes, fresh: true, stats }
}

function repoRoot(dir: string): string | null {
  if (existsSync(join(dir, '.git'))) return dir
  const parent = dirname(dir)
  return parent === dir ? null : repoRoot(parent)
}

/** `git status` gives paths from the root of the repository. Empty at the root, else with `/` at
 * the end. */
async function folderInRepo(cwd: string): Promise<string> {
  const real = await realpath(cwd).catch(() => cwd)
  const root = repoRoot(real)
  return root === null || root === real ? '' : `${relative(root, real)}/`
}

async function resolveStatus(projectPath: string) {
  const repos = await getColocatedRepos(projectPath)
  const prefixes = ['', ...repos.map((r) => `${r}/`)]
  const [host, ...colocated] = await Promise.all(prefixes.map((p) => resolveRepoStatus(projectPath, p)))
  // A folder that is gone, for example not mounted, says nothing about its repository.
  const isPlainFolder = !host.fresh && existsSync(projectPath) && repoRoot(projectPath) === null
  const results = isPlainFolder ? colocated : [host, ...colocated]
  if (results.length === 0) return { changes: [], stale: false, noRepo: true }

  const seen = new Set<string>()
  const changes: GitChange[] = []
  for (const repo of results) {
    for (const change of repo.changes) {
      if (seen.has(change.path)) continue
      seen.add(change.path)
      changes.push(change)
    }
  }

  if (results.some((r) => !r.fresh)) {
    return { changes, stale: true }
  }
  const stats = results.reduce(
    (acc, r) => ({ added: acc.added + (r.stats?.added ?? 0), deleted: acc.deleted + (r.stats?.deleted ?? 0) }),
    { added: 0, deleted: 0 },
  )
  return { changes, stale: false, stats }
}

app.get('/:project/status', withProject, async (c) => {
  const proj = c.var.project
  return c.json(await shareNext(statusRuns, proj.path, () => resolveStatus(proj.path)))
})

app.get('/:project/baseline', withProject, async (c) => {
  const proj = c.var.project
  const filePath = c.req.query('path')
  if (!filePath || unsafeFilePath(filePath)) {
    return c.json({ error: 'invalid path' }, 400)
  }

  const file = await resolveBaseline(proj.path, filePath)
  const show = ({ cwd, relPath }: FileRepo) => git(cwd, ['show', `HEAD:./${relPath}`])
  let result = await show(file)
  if (result.code === 128) {
    const indexed = await indexedFileRepo(file)
    if (indexed) result = await show(indexed)
  }
  if (!result.ok) {
    if (result.code === 128) return c.json({ content: '', exists: false })
    return fail(c, 500, 'git baseline failed')
  }
  return c.json({ content: editorText(result.stdout), exists: true })
})

/** With only its new path, git shows a renamed file as new as a whole. */
async function withOldPath(cwd: string, range: string[], path: string, diff: string): Promise<string> {
  if (!/^new file mode /m.test(diff)) return diff
  const renames = (await git(cwd, ['diff', '--relative', '--name-status', '-z', '--diff-filter=R', ...range, '--'])).stdout.split('\0')
  for (let i = 0; i + 2 < renames.length; i += 3) {
    // The filter: a file that became a folder of its name matches all files in it.
    if (renames[i + 2] === path || renames[i + 2] === argumentName(path)) return (await git(cwd, ['diff', '--diff-filter=R', ...range, '--', renames[i + 1], path])).stdout
  }
  return diff
}

const newFileDiff = async (cwd: string, path: string): Promise<string> =>
  (await git(cwd, ['diff', '--no-index', '--', '/dev/null', path])).stdout

app.get('/:project/diff', withProject, async (c) => {
  const proj = c.var.project

  const filePath = c.req.query('path')
  if (!filePath || unsafeFilePath(filePath)) {
    return c.json({ error: 'invalid path' }, 400)
  }

  const base = c.req.query('base')
  const compare = c.req.query('compare')

  if ((base && !compare) || (!base && compare)) {
    return c.json({ error: 'both base and compare params are required' }, 400)
  }

  if (base && compare) {
    if (unsafeRef(base) || unsafeRef(compare)) return fail(c, 400, 'invalid ref')
    const range = await compareRange(proj.path, base, compare)
    if (!range) return fail(c, 500, NO_ANSWER)
    const result = await git(proj.path, ['diff', ...range, '--', filePath])
    if (!result.ok) return compareFailed(c, result, base, compare)
    const isNew = compare === WORKING_TREE && (await untrackedFiles(proj.path, filePath))?.includes(filePath)
    return c.json({ diff: isNew ? await newFileDiff(proj.path, filePath) : await withOldPath(proj.path, range, filePath, result.stdout) })
  }

  // Only a colocated repo gets its own root: git never runs in the target of a symlink.
  const colocated = await colocatedFileRepo(proj.path, filePath)
  const file = colocated ?? { cwd: proj.path, relPath: filePath }
  const { cwd, relPath } = file
  const diffHead = async (repo: FileRepo) =>
    await withOldPath(repo.cwd, ['HEAD'], repo.relPath, (await git(repo.cwd, ['diff', 'HEAD', '--', repo.relPath])).stdout)
    || (await git(repo.cwd, ['diff', '--cached', 'HEAD', '--', repo.relPath])).stdout

  let diff = await diffHead(file)

  if (!diff) {
    const indexed = await indexedFileRepo(file)
    if (indexed) return c.json({ diff: await diffHead(indexed) })
  }

  // Not for a path outside the project (a symlink): git would show its content.
  if (!diff && (colocated || !await escapesProjectTree(proj.path, join(proj.path, filePath)))) {
    diff = await newFileDiff(cwd, relPath)
  }

  return c.json({ diff })
})

export interface Commit { hash: string; subject: string }

const MAX_COMMITS = 100

/** Newest first, without the merges themselves. With a path, git compares the trees of the whole
 * range, so only a project in a folder of its repository gives one. */
async function commitsBetween(cwd: string, base: string, compare: string): Promise<Commit[]> {
  if (base === WORKING_TREE) return []
  const range = `${base}..${compare === WORKING_TREE ? 'HEAD' : compare}`
  const { stdout } = await git(cwd, ['log', '--no-show-signature', `-${MAX_COMMITS}`, '--min-parents=1', '--max-parents=1', '--format=%h%x09%s', range, '--', ...(await folderInRepo(cwd) ? ['.'] : [])])
  return stdout.split('\n').filter(Boolean).map(line => {
    const tab = line.indexOf('\t')
    return { hash: line.slice(0, tab), subject: line.slice(tab + 1) }
  })
}

async function readCompare(cwd: string, base: string, compare: string) {
  const range = await compareRange(cwd, base, compare)
  const untracked = compare === WORKING_TREE && base !== WORKING_TREE ? await untrackedFiles(cwd) : []
  if (!range) return null
  const [result, statResult, commits] = await Promise.all([
    git(cwd, ['diff', '--relative', '--name-status', '-z', ...range, '--']),
    git(cwd, ['diff', '--relative', '--shortstat', ...range, '--']),
    commitsBetween(cwd, base, compare),
  ])

  if (result.ok && !untracked) return null

  const statusMap: Record<string, GitChange['status']> = { M: 'M', A: 'A', D: 'D', R: 'M' }
  const files: GitChange[] = []
  const fields = result.stdout.split('\0')
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const letter = fields[i][0]
    if (letter === 'R' || letter === 'C') i++ // The old path comes first.
    files.push({ path: fields[i + 1], status: statusMap[letter] ?? 'M', ...(letter === 'R' && { from: fields[i] }) })
  }
  // A file that git deleted and that is written again is one row, the new one.
  const isNew = new Set(untracked)
  const all = [...files.filter(({ path }) => !isNew.has(path)), ...(untracked ?? []).map((path): GitChange => ({ path, status: 'U' }))]
  return { result, answer: { base, files: all, stats: parseShortstat(statResult.stdout), commits } }
}

/** The page and an open diff ask at the same signal. */
const compareRuns: Runs<Awaited<ReturnType<typeof readCompare>>> = new Map()

app.get('/:project/compare', withProject, async (c) => {
  const { path } = c.var.project
  const compare = c.req.query('compare')
  if (!compare) return fail(c, 400, 'the compare query param is required')
  const base = c.req.query('base') || await defaultBase(path)
  if (unsafeRef(base) || unsafeRef(compare)) return fail(c, 400, 'invalid ref')

  const read = await shareNext(compareRuns, `${path}\0${base}\0${compare}`, () => readCompare(path, base, compare))
  if (!read) return fail(c, 500, NO_ANSWER)
  return read.result.ok ? c.json(read.answer) : compareFailed(c, read.result, base, compare)
})

export const gitRoutes = app
