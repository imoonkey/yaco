import { createReadStream, existsSync } from 'fs'
import { Readable } from 'stream'
import { readdir, lstat, stat, readFile, writeFile, mkdir, realpath, rename as fsRename, rm } from 'fs/promises'
import { execFile } from 'child_process'
import { isUtf8 } from 'buffer'
import { join, relative, resolve, dirname, normalize, basename, extname } from 'path'
import { Hono } from 'hono'
import { getProjectGitignore, type PathIgnore } from '../lib/gitignore'
import { getColocatedRepos } from '../lib/colocatedRepos'
import { FILE_SIZE_LIMIT, RAW_FILE_SIZE_LIMIT } from '../lib/constants'
import { buildSearchIndex, shouldIgnoreEntry } from '../lib/search-index'
import { differOnlyInForm, diskOf } from '../lib/disk-names'
import { editorText, isCrlf, withCrlf } from '../lib/line-ends'
import { withKeyedLock } from '../lib/keyed-lock'
import { entryId, forgetTrashed, moveToTrash, trashedItem } from '../lib/trash'
import { fail } from '../lib/response'
import { withProject, type ProjectEnv } from '../middleware/project'

export interface FileNode {
  name: string
  path: string
  type: 'file' | 'dir'
  children?: FileNode[]
  gitignored?: boolean
  colocated?: true
}

async function listDir(absDir: string, basePath: string, ig: PathIgnore | null, relPrefix?: string, colocated?: Set<string>): Promise<FileNode[]> {
  let entries
  try {
    entries = await readdir(absDir, { withFileTypes: true })
  } catch (e) {
    console.warn(`[files] failed to read directory ${absDir}:`, e)
    return []
  }

  const filtered = entries.filter(e => !shouldIgnoreEntry(e.name))

  const resolved = await Promise.all(filtered.map(async (entry) => {
    let isDir = entry.isDirectory()
    if (entry.isSymbolicLink()) {
      try {
        const info = await stat(join(absDir, entry.name))
        isDir = info.isDirectory()
      } catch { /* a dead link counts as a file */ }
    }
    return { entry, isDir }
  }))

  resolved.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return a.entry.name.localeCompare(b.entry.name)
  })

  return resolved.map(({ entry, isDir }) => {
    const relPath = relPrefix ? join(relPrefix, entry.name) : relative(basePath, join(absDir, entry.name))
    const ignored = ig ? ig.ignores(isDir ? relPath + '/' : relPath) : false

    if (isDir) {
      const isColocated = colocated?.has(relPath)
      return { name: entry.name, path: relPath, type: 'dir', children: [], ...(ignored && { gitignored: true }), ...(isColocated && { colocated: true }) } satisfies FileNode
    }
    return { name: entry.name, path: relPath, type: 'file', ...(ignored && { gitignored: true }) } satisfies FileNode
  })
}

type ResolveResult = { path: string } | { error: 'not_found' | 'forbidden' }

async function resolveAndValidate(projectPath: string, filePath: string): Promise<ResolveResult> {
  const absPath = join(projectPath, filePath)
  if (!existsSync(absPath)) return { error: 'not_found' }
  // Stop `../` in the path itself, but follow a link that points outside.
  const normalizedProject = normalize(projectPath).replace(/\/+$/, '')
  if (!normalize(absPath).startsWith(normalizedProject + '/')) return { error: 'forbidden' }
  const resolved = await realpath(absPath)
  return { path: resolved }
}

/** Does not follow a link: the operations that change the entry must not change its target. */
async function resolveEntry(projectPath: string, filePath: string): Promise<ResolveResult> {
  const root = resolve(projectPath)
  const absPath = resolve(root, `./${filePath}`)
  if (!absPath.startsWith(`${root}/`)) return { error: 'forbidden' }
  return lstat(absPath).then(() => ({ path: absPath }), () => ({ error: 'not_found' }))
}

function validateNewPath(projectPath: string, filePath: string): string | null {
  if (!filePath || filePath.split('/').includes('..') || normalize(filePath) !== filePath.replace(/\\/g, '/')) return null
  const normalizedProject = normalize(projectPath).replace(/\/+$/, '')
  const absPath = join(normalizedProject, filePath)
  if (!absPath.startsWith(normalizedProject + '/')) return null
  return absPath
}

/** Fails when the project itself is gone: `mkdir` would make it again, also in the place of a disk that is away. */
async function makeFolder(projectPath: string, folder: string): Promise<void> {
  await stat(projectPath)
  await mkdir(folder, { recursive: true })
}

/** False when a link has the place of a folder on the way. What is not there yet does not count. */
const leadsToItself = (folder: string): Promise<boolean> => realpath(folder).then(real => real === folder, (err: NodeJS.ErrnoException) => {
  if (err.code !== 'ENOENT') throw err
  return leadsToItself(dirname(folder))
})

/** A read of a pipe or a device can wait forever, and it holds one of the few I/O threads. */
const NOT_A_FILE = 'not a regular file'

/** One at a time for all names of a disk: two paths, also of two projects, can lead to one entry.
 * Not for all disks: a write on a network disk that is away never ends. */
const takeName = async <T>(folder: string, fn: () => Promise<T>): Promise<T> =>
  withKeyedLock(`file names of disk ${await diskOf(folder)}`, fn)

/** The page moves all selected files at once, and a rename writes over a file without a word. False
 * when the name is taken. */
const renameToFree = (from: string, to: string): Promise<boolean> => takeName(dirname(to), async () => {
  const [source, target] = await Promise.all([lstat(from), lstat(to).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err
    return null
  })])
  if (target) {
    // The disk of a Mac finds `a` also as `A`: the folder then has no entry with the new name.
    const isSource = target.ino === source.ino && target.dev === source.dev && differOnlyInForm(from, to)
    if (!isSource || (await readdir(dirname(to))).includes(basename(to))) return false
  }
  await fsRename(from, to)
  return true
})

const app = new Hono<ProjectEnv>()

app.get('/:project', withProject, async (c) => {
  const proj = c.var.project

  const ig = await getProjectGitignore(proj.path)
  const colocated = new Set(await getColocatedRepos(proj.path))
  const tree = await listDir(proj.path, proj.path, ig, undefined, colocated)
  return c.json(tree)
})

app.get('/:project/search-index', withProject, async (c) =>
  c.json(await buildSearchIndex(c.var.project.path, c.req.query('ignored') === 'true')))

app.get('/:project/children', withProject, async (c) => {
  const proj = c.var.project
  const dirPath = c.req.query('dir')
  if (!dirPath) return c.json({ error: 'dir query param required' }, 400)

  const result = await resolveAndValidate(proj.path, dirPath)
  if ('error' in result) return fail(c, result.error === 'not_found' ? 404 : 403, result.error === 'not_found' ? 'Directory not found' : 'Path traversal denied')

  const info = await stat(result.path)
  if (!info.isDirectory()) return c.json({ error: 'not a directory' }, 400)

  const ig = await getProjectGitignore(proj.path)
  const colocated = new Set(await getColocatedRepos(proj.path))
  const children = await listDir(result.path, proj.path, ig, dirPath, colocated)
  return c.json(children)
})

app.get('/:project/content', withProject, async (c) => {
  const proj = c.var.project
  const filePath = c.req.query('path')
  if (!filePath) return c.json({ error: 'path required' }, 400)

  const result = await resolveAndValidate(proj.path, filePath)
  if ('error' in result) return fail(c, result.error === 'not_found' ? 404 : 403, result.error === 'not_found' ? 'File not found' : 'Path traversal denied')

  const info = await stat(result.path)
  if (!info.isFile()) return fail(c, 400, NOT_A_FILE)
  if (info.size > FILE_SIZE_LIMIT) return c.json({ error: 'file too large' }, 413)

  const bytes = await readFile(result.path)
  // `readOnly`: a save would lose the bytes that are not UTF-8, so the PUT refuses it.
  return c.json({ content: editorText(bytes.toString('utf-8')), path: filePath, revision: info.mtimeMs, ...(!isUtf8(bytes) && { readOnly: true }) })
})

const RAW_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
}

type ByteRange = { start: number; end: number }

function parseRange(header: string, size: number): ByteRange | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || (!match[1] && !match[2])) return null
  const [, first, last] = match
  const start = first ? Number(first) : Math.max(size - Number(last), 0)
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1
  return start <= end ? { start, end } : null
}

app.get('/:project/raw', withProject, async (c) => {
  const proj = c.var.project
  const filePath = c.req.query('path')
  if (!filePath) return fail(c, 400, 'path required')

  const result = await resolveAndValidate(proj.path, filePath)
  if ('error' in result) return fail(c, result.error === 'not_found' ? 404 : 403, result.error === 'not_found' ? 'File not found' : 'Path traversal denied')

  const info = await stat(result.path)
  if (!info.isFile()) return fail(c, 400, NOT_A_FILE)

  const ext = extname(result.path).toLowerCase()
  const mime = RAW_MIME[ext] ?? 'application/octet-stream'
  if (!mime.startsWith('video/') && info.size > RAW_FILE_SIZE_LIMIT) return fail(c, 413, 'file too large')

  const headers = {
    'Content-Type': mime,
    'Content-Disposition': 'inline',
    'Cache-Control': 'no-cache',
    'Accept-Ranges': 'bytes',
    // An SVG that opens as a page can run scripts, and this is the origin of the API.
    ...(ext === '.svg' && { 'Content-Security-Policy': 'sandbox' }),
  }
  // Hono drops the body of a HEAD answer without a cancel, so its file would stay open.
  const isHead = c.req.raw.method === 'HEAD'
  const open = (range?: ByteRange) => isHead ? null : Readable.toWeb(createReadStream(result.path, range)) as ReadableStream
  const rangeHeader = c.req.header('range')
  if (!rangeHeader) {
    return new Response(open(), { headers: { ...headers, 'Content-Length': String(info.size) } })
  }

  const range = parseRange(rangeHeader, info.size)
  if (!range) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${info.size}` } })
  }
  return new Response(open(range), {
    status: 206,
    headers: {
      ...headers,
      'Content-Range': `bytes ${range.start}-${range.end}/${info.size}`,
      'Content-Length': String(range.end - range.start + 1),
    },
  })
})

app.put('/:project/content', withProject, async (c) => {
  const proj = c.var.project
  const filePath = c.req.query('path')
  if (!filePath) return c.json({ error: 'path required' }, 400)

  const { content, baseRevision } = await c.req.json<{ content: string; baseRevision?: number }>()
  const result = await resolveAndValidate(proj.path, filePath)
  if ('error' in result) {
    if (result.error === 'forbidden') return fail(c, 403, 'Path traversal denied')
    // The file was deleted under the editor: a save creates it again. A dead link is an entry, and
    // a write through it could land outside the project.
    const absPath = validateNewPath(proj.path, filePath)
    if (!absPath || await lstat(absPath).catch(() => null)) return fail(c, 404, 'File not found')
    await makeFolder(proj.path, dirname(absPath))
    try {
      await takeName(dirname(absPath), () => writeFile(absPath, content, { encoding: 'utf-8', flag: 'wx' }))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      return fail(c, 409, 'revision conflict')
    }
    return c.json({ revision: (await stat(absPath)).mtimeMs }, 201)
  }

  // The check of the revision and the write are one step, and no move puts another file there between.
  return takeName(dirname(result.path), async () => {
    const info = await stat(result.path)
    if (!info.isFile()) return fail(c, 400, NOT_A_FILE)
    if (baseRevision != null && info.mtimeMs !== baseRevision) {
      return c.json({ error: 'revision conflict', currentRevision: info.mtimeMs }, 409)
    }

    const old = await readFile(result.path)
    if (!isUtf8(old)) return fail(c, 415, 'the file is not UTF-8 text')

    await writeFile(result.path, isCrlf(old.toString('utf-8')) ? withCrlf(content) : content, 'utf-8')
    const updated = await stat(result.path)
    return c.json({ revision: updated.mtimeMs })
  })
})

app.post('/:project/create-file', withProject, async (c) => {
  const proj = c.var.project
  const { path: filePath } = await c.req.json<{ path: string }>()
  if (!filePath) return c.json({ error: 'path required' }, 400)

  const absPath = validateNewPath(proj.path, filePath)
  if (!absPath) return c.json({ error: 'invalid path' }, 400)

  await makeFolder(proj.path, dirname(absPath))
  try {
    await takeName(dirname(absPath), () => writeFile(absPath, '', { flag: 'wx' }))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    return c.json({ error: 'already exists' }, 409)
  }
  return c.json({ path: filePath })
})

app.post('/:project/create-dir', withProject, async (c) => {
  const proj = c.var.project
  const { path: dirPath } = await c.req.json<{ path: string }>()
  if (!dirPath) return c.json({ error: 'path required' }, 400)

  const absPath = validateNewPath(proj.path, dirPath)
  if (!absPath) return c.json({ error: 'invalid path' }, 400)
  if (existsSync(absPath)) return c.json({ error: 'already exists' }, 409)

  await takeName(dirname(absPath), () => makeFolder(proj.path, absPath))
  return c.json({ path: dirPath })
})

app.post('/:project/rename', withProject, async (c) => {
  const proj = c.var.project
  const { oldPath, newPath } = await c.req.json<{ oldPath: string; newPath: string }>()
  if (!oldPath || !newPath) return c.json({ error: 'oldPath and newPath required' }, 400)

  const resolvedOld = await resolveEntry(proj.path, oldPath)
  if ('error' in resolvedOld) return fail(c, resolvedOld.error === 'not_found' ? 404 : 403, resolvedOld.error === 'not_found' ? 'Source not found' : 'Path traversal denied')

  const absNew = validateNewPath(proj.path, newPath)
  if (!absNew) return c.json({ error: 'invalid new path' }, 400)
  if (!await renameToFree(resolvedOld.path, absNew)) return fail(c, 409, 'target already exists')
  return c.json({})
})

app.post('/:project/move', withProject, async (c) => {
  const proj = c.var.project
  const { sourcePath, destDir } = await c.req.json<{ sourcePath: string; destDir: string }>()
  if (!sourcePath || typeof destDir !== 'string') return c.json({ error: 'sourcePath and destDir required' }, 400)

  const resolvedSource = await resolveEntry(proj.path, sourcePath)
  if ('error' in resolvedSource) return fail(c, resolvedSource.error === 'not_found' ? 404 : 403, resolvedSource.error === 'not_found' ? 'Source not found' : 'Path traversal denied')

  const targetRel = join(destDir, basename(sourcePath))
  const absTarget = validateNewPath(proj.path, targetRel)
  if (!absTarget) return c.json({ error: 'invalid target path' }, 400)
  if (!await renameToFree(resolvedSource.path, absTarget)) return fail(c, 409, 'target already exists')
  return c.json({ newPath: targetRel })
})

app.post('/:project/reveal', withProject, async (c) => {
  const proj = c.var.project
  const { path: filePath } = await c.req.json<{ path: string }>()
  if (!filePath) return c.json({ error: 'path required' }, 400)

  const result = await resolveAndValidate(proj.path, filePath)
  if ('error' in result) return fail(c, result.error === 'not_found' ? 404 : 403, result.error === 'not_found' ? 'File not found' : 'Path traversal denied')

  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open'
  const args = process.platform === 'darwin' ? ['-R', result.path] : [dirname(result.path)]
  execFile(cmd, args, (err) => { if (err) console.warn('[files] reveal failed:', err) })
  return c.json({})
})

app.post('/:project/delete', withProject, async (c) => {
  const proj = c.var.project
  // `forever` is the `entry` of the answer without a trash: the user agreed to delete that one only.
  const { path: filePath, forever } = await c.req.json<{ path: string; forever?: unknown }>()
  if (!filePath) return c.json({ error: 'path required' }, 400)

  const result = await resolveEntry(proj.path, filePath)
  if ('error' in result) return fail(c, result.error === 'not_found' ? 404 : 403, result.error === 'not_found' ? 'File not found' : 'Path traversal denied')

  if (forever !== undefined) {
    const entry = await lstat(result.path)
    if (forever !== entryId(entry)) return fail(c, 409, 'another one has its place now')
    await rm(result.path, { recursive: entry.isDirectory() })
    return c.json({})
  }
  try {
    return c.json({ undo: await takeName(dirname(result.path), () => moveToTrash(result.path)) })
  } catch (err) {
    const entry = await lstat(result.path).catch(() => null)
    if (!entry) return fail(c, 404, 'File not found')
    console.warn(`[files] no trash for ${result.path}:`, err)
    return fail(c, 409, 'it cannot go to the trash', { noTrash: true, folder: entry.isDirectory(), entry: entryId(entry) })
  }
})

app.post('/:project/restore', withProject, async (c) => {
  const { id } = await c.req.json<{ id: string }>()
  const item = await trashedItem(id)
  if (!item) return fail(c, 404, 'it is not in the trash any more')

  if (!await leadsToItself(dirname(item.from))) return fail(c, 409, 'its folder is another one now. The deleted one is still in the trash')
  await makeFolder(c.var.project.path, dirname(item.from))
  if (!await renameToFree(item.to, item.from)) return fail(c, 409, 'a new one has its place. The deleted one is still in the trash')
  await forgetTrashed(id)
  return c.json({})
})

export const fileRoutes = app
