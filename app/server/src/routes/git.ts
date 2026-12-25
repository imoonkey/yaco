import { Hono, type Context } from 'hono'
import { existsSync } from 'fs'
import { realpath } from 'fs/promises'
import { join, dirname, basename, relative, sep } from 'path'
import { readGit, type GitRead } from '../lib/read-git'
import { editorText } from '../lib/line-ends'
import { diskNames, indexName } from '../lib/disk-names'
import { fail } from '../lib/response'
import { shareNext, type Runs } from '../lib/share-running'
import { getColocatedRepos } from '../lib/colocatedRepos'
import { withProject, type ProjectEnv } from '../middleware/project'

export interface GitChange {
  path: string
  status: 'M' | 'A' | 'D' | 'U'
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

function compareRange(base: string, compare: string): string[] {
  if (compare === WORKING_TREE) return base === WORKING_TREE ? ['HEAD', 'HEAD'] : [base]
  return base === WORKING_TREE ? ['-R', compare] : [base, compare]
}

function compareFailed(c: Context, { code }: GitOutput, base: string, compare: string) {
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

  const [status, statResult, folder] = await Promise.all([
    git(cwd, ['status', '--porcelain', '-z', '--', '.']),
    git(cwd, ['diff', '--shortstat', '--', '.']),
    folderInRepo(cwd),
  ])

  // A folder that is new as a whole is one entry.
  const isNew = folder !== '' && status.stdout.normalize('NFC') === `?? ${folder}\0`.normalize('NFC')
  const result = isNew ? await git(cwd, ['status', '--porcelain', '-z', '--untracked-files=all', '--', '.']) : status

  if (!result.ok) {
    return { prefix, changes: gitSnapshots.get(key) ?? [], fresh: false }
  }

  const entries = result.stdout.split('\0').filter(Boolean)
  // By count and not by length: git can give the folder in another Unicode form than the disk.
  const depth = folder.split('/').length - 1
  const paths: string[] = []
  const statuses: GitChange['status'][] = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const xy = entry.substring(0, 2)
    paths.push(entry.substring(3).split('/').slice(depth).join('/'))
    statuses.push(parseStatus(xy))
    if (/[RC]/.test(xy)) i++
  }
  const names = await diskNames(cwd, paths)
  const changes = names.map((name, i): GitChange => ({ path: prefix + name, status: statuses[i] }))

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
    const result = await git(proj.path, ['diff', ...compareRange(base, compare), '--', filePath])
    if (!result.ok) return compareFailed(c, result, base, compare)
    return c.json({ diff: result.stdout })
  }

  // Only a colocated repo gets its own root: git never runs in the target of a symlink.
  const colocated = await colocatedFileRepo(proj.path, filePath)
  const file = colocated ?? { cwd: proj.path, relPath: filePath }
  const { cwd, relPath } = file
  const diffHead = async (repo: FileRepo) =>
    (await git(repo.cwd, ['diff', 'HEAD', '--', repo.relPath])).stdout
    || (await git(repo.cwd, ['diff', '--cached', 'HEAD', '--', repo.relPath])).stdout

  let diff = await diffHead(file)

  if (!diff) {
    const indexed = await indexedFileRepo(file)
    if (indexed) return c.json({ diff: await diffHead(indexed) })
  }

  // Not for a path outside the project (a symlink): git would show its content.
  if (!diff && (colocated || !await escapesProjectTree(proj.path, join(proj.path, filePath)))) {
    diff = (await git(cwd, ['diff', '--no-index', '--', '/dev/null', relPath])).stdout
  }

  return c.json({ diff })
})

app.get('/:project/compare', withProject, async (c) => {
  const proj = c.var.project
  const base = c.req.query('base')
  const compare = c.req.query('compare')

  if (!base || !compare) {
    return fail(c, 400, 'base and compare query params are required')
  }
  if (unsafeRef(base) || unsafeRef(compare)) return fail(c, 400, 'invalid ref')

  const result = await git(proj.path, ['diff', '--relative', '--name-status', '-z', ...compareRange(base, compare), '--'])
  if (!result.ok) return compareFailed(c, result, base, compare)

  const statusMap: Record<string, GitChange['status']> = { M: 'M', A: 'A', D: 'D', R: 'M' }

  const files: GitChange[] = []
  const fields = result.stdout.split('\0')
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const letter = fields[i][0]
    if (letter === 'R' || letter === 'C') i++ // The old path comes first.
    files.push({ path: fields[i + 1], status: statusMap[letter] ?? 'M' })
  }

  const statResult = await git(proj.path, ['diff', '--relative', '--shortstat', ...compareRange(base, compare), '--'])
  const stats = parseShortstat(statResult.stdout)

  return c.json({ files, stats })
})

export const gitRoutes = app
