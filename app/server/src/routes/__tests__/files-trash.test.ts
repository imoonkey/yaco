import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, symlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

let root: string
let project: string
/** Folders below it are on another disk, as `stat` tells it. */
let otherDisk: string | null = null
let renameError: string | null = null
let sameInode = false
vi.mock('../../lib/projects', () => ({ loadProjects: () => Promise.resolve([{ name: 'p', path: project }]) }))
vi.mock('fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs/promises')>()
  const stat = async (path: string) => {
    const info = await fs.stat(path)
    return otherDisk && `${path}/`.startsWith(`${otherDisk}/`) ? Object.assign(info, { dev: -1 }) : info
  }
  const rename = async (from: string, to: string) => {
    if (renameError) throw Object.assign(new Error(renameError), { code: renameError })
    return fs.rename(from, to)
  }
  const lstat = async (path: string) => Object.assign(await fs.lstat(path), sameInode && { ino: 7, birthtimeMs: 7 })
  return { ...fs, stat, lstat, rename }
})

const { fileRoutes } = await import('../files')

const post = async (action: string, body: unknown) => {
  const res = await fileRoutes.request(`/p/${action}`, { method: 'POST', body: JSON.stringify(body) })
  return { status: res.status, body: await res.json() as Record<string, unknown> }
}
const remove = (path: string) => post('delete', { path })
const undo = (answer: { body: Record<string, unknown> }) => post('restore', { id: answer.body.undo })
const text = (...path: string[]) => readFile(join(...path), 'utf-8')
const onPlatform = (name: string) => vi.spyOn(process, 'platform', 'get').mockReturnValue(name as NodeJS.Platform)
const uid = process.getuid!()
let trash: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'files-trash-')))
  project = join(root, 'disk/project')
  trash = join(root, 'data/Trash')
  await mkdir(project, { recursive: true })
  vi.stubEnv('HOME', join(root, 'home'))
  vi.stubEnv('XDG_DATA_HOME', join(root, 'data'))
  await mkdir(join(root, 'home/.Trash'), { recursive: true })
  await writeFile(join(project, 'a b%.txt'), 'A')
  onPlatform('linux')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  otherDisk = null
  renameError = null
  sameInode = false
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

describe('a delete on Linux', () => {
  it('goes to the trash of the desktop, and undo brings it back', async () => {
    const answer = await remove('a b%.txt')
    expect(answer.status).toBe(200)
    expect(await readdir(project)).toEqual([])
    expect(await text(trash, 'files/a b%.txt')).toBe('A')
    expect(await text(trash, 'info/a b%.txt.trashinfo')).toMatch(
      new RegExp(`^\\[Trash Info\\]\nPath=${project}/a%20b%25\\.txt\nDeletionDate=\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\n$`))
    expect((await undo(answer)).status).toBe(200)
    expect(await text(project, 'a b%.txt')).toBe('A')
    expect([...await readdir(join(trash, 'files')), ...await readdir(join(trash, 'info'))]).toEqual([])
    expect((await undo(answer)).status).toBe(404)
  })

  it('keeps both of two with one name, also beside a file without its information', async () => {
    await mkdir(join(trash, 'files'), { recursive: true })
    await writeFile(join(trash, 'files/x.txt'), 'old')
    const answers = []
    for (const words of ['one', 'two']) {
      await writeFile(join(project, 'x.txt'), words)
      answers.push(await remove('x.txt'))
    }
    expect((await readdir(join(trash, 'files'))).sort()).toEqual(['x.2.txt', 'x.3.txt', 'x.txt'])
    expect((await readdir(join(trash, 'info'))).sort()).toEqual(['x.2.txt.trashinfo', 'x.3.txt.trashinfo'])
    expect(await text(trash, 'files/x.txt')).toBe('old')
    expect((await undo(answers[0]!)).status).toBe(200)
    expect(await text(project, 'x.txt')).toBe('one')
  })

  it('takes a name that leaves no room for the one of its information', async () => {
    const name = `${'x'.repeat(246)}.txt`
    await writeFile(join(project, name), 'long')
    const answer = await remove(name)
    expect(answer.status).toBe(200)
    const [info] = await readdir(join(trash, 'info'))
    expect(await text(trash, 'info', info!)).toContain(`/${name}\n`)
    await undo(answer)
    expect(await text(project, name)).toBe('long')
  })

  it('takes a folder with all in it, and of a link only the link', async () => {
    await mkdir(join(project, 'dir/deep'), { recursive: true })
    await writeFile(join(project, 'dir/deep/x'), 'x')
    await symlink(join(project, 'dir'), join(project, 'link'))
    const linkAnswer = await remove('link')
    expect(await text(project, 'dir/deep/x')).toBe('x')
    const dir = await remove('dir')
    expect(await text(trash, 'files/dir/deep/x')).toBe('x')
    await undo(dir)
    await undo(linkAnswer)
    expect(await text(project, 'link/deep/x')).toBe('x')
    expect(await readlink(join(project, 'link'))).toBe(join(project, 'dir'))
  })

  it('uses the trash of another disk, with a path from the top of that disk', async () => {
    otherDisk = join(root, 'disk')
    const answer = await remove('a b%.txt')
    expect(await text(otherDisk, `.Trash-${uid}/files/a b%.txt`)).toBe('A')
    expect(await text(otherDisk, `.Trash-${uid}/info/a b%.txt.trashinfo`)).toContain('\nPath=project/a%20b%25.txt\n')
    expect(await readdir(root)).not.toContain('data')
    await undo(answer)
    expect(await text(project, 'a b%.txt')).toBe('A')
    await mkdir(join(otherDisk, '.Trash'))
    await chmod(join(otherDisk, '.Trash'), 0o1777)
    await remove('a b%.txt')
    expect(await text(otherDisk, `.Trash/${uid}/files/a b%.txt`)).toBe('A')
  })
})

describe('a delete on a Mac', () => {
  beforeEach(() => { onPlatform('darwin') })

  it('goes to ~/.Trash, two with one name too, and undo brings it back', async () => {
    const first = await remove('a b%.txt')
    await writeFile(join(project, 'a b%.txt'), 'B')
    await remove('a b%.txt')
    expect((await readdir(join(root, 'home/.Trash'))).sort()).toEqual(['a b%.2.txt', 'a b%.txt'])
    await undo(first)
    expect(await text(project, 'a b%.txt')).toBe('A')
  })

  it('uses the trash of another disk only if that disk has one', async () => {
    otherDisk = join(root, 'disk')
    expect(await remove('a b%.txt')).toMatchObject({ status: 409, body: { noTrash: true } })
    await mkdir(join(otherDisk, '.Trashes'))
    expect((await remove('a b%.txt')).status).toBe(200)
    expect(await text(otherDisk, `.Trashes/${uid}/a b%.txt`)).toBe('A')
  })
})

describe('undo', () => {
  it('never writes over a new file, and works after that one is gone', async () => {
    const answer = await remove('a b%.txt')
    await writeFile(join(project, 'a b%.txt'), 'new')
    expect((await undo(answer)).status).toBe(409)
    expect(await text(project, 'a b%.txt')).toBe('new')
    expect(await text(trash, 'files/a b%.txt')).toBe('A')
    await rm(join(project, 'a b%.txt'))
    expect((await undo(answer)).status).toBe(200)
  })

  it('makes a folder again that went in the meantime', async () => {
    await mkdir(join(project, 'dir'))
    await writeFile(join(project, 'dir/x'), 'x')
    const answer = await remove('dir/x')
    await rm(join(project, 'dir'), { recursive: true })
    expect((await undo(answer)).status).toBe(200)
    expect(await text(project, 'dir/x')).toBe('x')
  })

  it.each([['another file with its name and inode', true], ['another file', false]])('of an older delete does not take %s from the trash', async (_, same) => {
    sameInode = same
    const first = await remove('a b%.txt')
    await rm(trash, { recursive: true })
    await mkdir(join(project, 'dir'))
    await writeFile(join(project, 'dir/a b%.txt'), 'other')
    const second = await remove('dir/a b%.txt')
    expect((await undo(first)).status).toBe(404)
    expect(await readdir(project)).toEqual(['dir'])
    expect((await undo(second)).status).toBe(200)
  })

  it('of an older delete does not take the same file that was deleted at another place', async () => {
    const first = await remove('a b%.txt')
    await mkdir(join(project, 'dir'))
    await rename(join(trash, 'files/a b%.txt'), join(project, 'dir/a b%.txt'))
    await rm(join(trash, 'info/a b%.txt.trashinfo'))
    const second = await remove('dir/a b%.txt')
    expect((await undo(first)).status).toBe(404)
    expect((await undo(second)).status).toBe(200)
    expect(await text(project, 'dir/a b%.txt')).toBe('A')
  })

  it('brings back both names of one file, also when they differ only in the case', async () => {
    const other = await lstat(join(project, 'A B%.TXT')).then(() => 'y', () => 'X') // The disk of a Mac has no `X` beside `x`.
    for (const name of ['x', other]) await link(join(project, 'a b%.txt'), join(project, name))
    const answers = [await remove('x'), await remove(other)]
    for (const answer of answers) expect((await undo(answer)).status).toBe(200)
    const inodes = await Promise.all(['a b%.txt', 'x', other].map(async name => (await lstat(join(project, name))).ino))
    expect(new Set(inodes).size).toBe(1)
  })

  it('does not follow a link that has the place of the folder now', async () => {
    await mkdir(join(project, 'dir/deep'), { recursive: true })
    await writeFile(join(project, 'dir/deep/x'), 'x')
    const answer = await remove('dir/deep/x')
    await rm(join(project, 'dir'), { recursive: true })
    await symlink(join(root, 'home'), join(project, 'dir'))
    expect((await undo(answer)).status).toBe(409)
    expect(await readdir(join(root, 'home'))).toEqual(['.Trash'])
    expect(await text(trash, 'files/x')).toBe('x')
  })
})

describe('without a trash', () => {
  it.each(['EXDEV', 'EACCES', 'ENOSPC'])('says so after %s, changes nothing, and deletes for ever only on demand', async (code) => {
    await mkdir(join(project, 'dir'))
    await writeFile(join(project, 'dir/x'), 'x')
    renameError = code
    expect(await remove('dir')).toMatchObject({ status: 409, body: { noTrash: true, folder: true } })
    expect(await remove('a b%.txt')).toMatchObject({ status: 409, body: { noTrash: true, folder: false } })
    expect(await text(project, 'dir/x')).toBe('x')
    expect(await readdir(join(trash, 'info'))).toEqual([])
    const { entry } = (await remove('dir')).body
    expect((await post('delete', { path: 'dir', forever: entry })).status).toBe(200)
    expect(await readdir(project)).toEqual(['a b%.txt'])
  })

  it('never deletes for ever what came to the place after the question', async () => {
    renameError = 'EXDEV'
    sameInode = true
    const { entry } = (await remove('a b%.txt')).body
    await rm(join(project, 'a b%.txt'))
    await mkdir(join(project, 'a b%.txt/new'), { recursive: true })
    for (const forever of [entry, true, 'false']) expect((await post('delete', { path: 'a b%.txt', forever })).status).toBe(409)
    expect(await readdir(join(project, 'a b%.txt'))).toEqual(['new'])
  })

  it('takes no folder of the disk that is a link', async () => {
    otherDisk = join(root, 'disk')
    await symlink(join(root, 'home'), join(otherDisk, `.Trash-${uid}`))
    expect(await remove('a b%.txt')).toMatchObject({ status: 409, body: { noTrash: true } })
    expect(await readdir(join(root, 'home'))).toEqual(['.Trash'])
  })
})
