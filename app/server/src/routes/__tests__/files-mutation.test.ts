import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { link, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, utimes, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

let project: string
let outside: string
let trash: string
let otherDisk = { path: '', dev: 0 }
vi.mock('../../lib/projects', () => ({
  loadProjects: () => Promise.resolve([{ name: 'p', path: project }, { name: 'other', path: outside }, { name: 'inner', path: join(project, 'inner') }]),
}))
vi.mock('fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs/promises')>()
  const mkdir = (path: string, ...rest: unknown[]) => (path.endsWith('/hangs') ? new Promise(() => {}) : fs.mkdir(path, ...rest as [object]))
  const writeFile = (path: string, ...rest: unknown[]) => (path.endsWith('/hangs.txt') ? new Promise(() => {}) : fs.writeFile(path, ...rest as [string]))
  const stat = async (path: string) => {
    const info = await fs.stat(path)
    return path === otherDisk.path ? Object.assign(info, { dev: otherDisk.dev }) : info
  }
  return { ...fs, mkdir, writeFile, stat }
})

const { fileRoutes } = await import('../files')

const post = (action: string, body: unknown) =>
  fileRoutes.request(`/p/${action}`, { method: 'POST', body: JSON.stringify(body) })

beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), 'files-mutation-'))
  outside = await mkdtemp(join(tmpdir(), 'files-mutation-outside-'))
  await writeFile(join(outside, 'keep.txt'), 'keep')
  trash = await mkdtemp(join(tmpdir(), 'files-mutation-trash-'))
  await mkdir(join(trash, '.Trash'))
  vi.stubEnv('HOME', trash)
  vi.stubEnv('XDG_DATA_HOME', trash)
  await symlink(outside, join(project, 'link'))
})
afterEach(async () => {
  await rm(project, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
  await rm(trash, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

describe('delete, rename and move of a symlink', () => {
  it.each(['link', 'link/'])('deletes %s and keeps its target', async (path) => {
    expect((await post('delete', { path })).status).toBe(200)
    expect(await readdir(project)).toEqual([])
    expect(await readFile(join(outside, 'keep.txt'), 'utf-8')).toBe('keep')
  })

  it('deletes a link whose target is gone', async () => {
    await symlink(join(outside, 'none'), join(project, 'dead'))
    expect((await post('delete', { path: 'dead' })).status).toBe(200)
    expect(await readdir(project)).toEqual(['link'])
  })

  it('renames and moves the link, not its target', async () => {
    await mkdir(join(project, 'dir'))
    expect((await post('rename', { oldPath: 'link', newPath: 'renamed' })).status).toBe(200)
    expect((await post('move', { sourcePath: 'renamed', destDir: 'dir' })).status).toBe(200)
    expect((await post('move', { sourcePath: 'dir/renamed', destDir: '' })).status).toBe(200)
    expect((await post('move', { sourcePath: 'renamed', destDir: 'dir' })).status).toBe(200)
    expect((await lstat(join(project, 'dir/renamed'))).isSymbolicLink()).toBe(true)
    expect(await readlink(join(project, 'dir/renamed'))).toBe(outside)
    expect(await readdir(outside)).toEqual(['keep.txt'])
  })

  it('still refuses a path out of the project, and the project itself', async () => {
    for (const path of [`../${outside.split('/').pop()}`, '.', 'link/..']) {
      expect((await post('delete', { path })).status).toBe(403)
    }
    expect((await post('delete', { path: 'none' })).status).toBe(404)
  })
})

describe('rename onto an existing entry', () => {
  it('answers 409 and changes neither file', async () => {
    await writeFile(join(project, 'a.txt'), 'A')
    await writeFile(join(project, 'b.txt'), 'B')
    expect((await post('rename', { oldPath: 'a.txt', newPath: 'b.txt' })).status).toBe(409)
    expect(await readFile(join(project, 'a.txt'), 'utf-8')).toBe('A')
    expect(await readFile(join(project, 'b.txt'), 'utf-8')).toBe('B')
  })
})

describe('rename onto another name of the same file', () => {
  it('answers 409 for a hard link that differs only in the Unicode form', async ({ skip }) => {
    const [oldPath, newPath] = ['é.txt'.normalize('NFD'), 'é.txt'.normalize('NFC')]
    await writeFile(join(project, oldPath), '')
    await link(join(project, oldPath), join(project, newPath)).catch(() => skip('the disk has one name for both'))
    expect((await post('rename', { oldPath, newPath })).status).toBe(409)
  })

  it('answers 409 for a hard link', async () => {
    await writeFile(join(project, 'a.txt'), 'A')
    await link(join(project, 'a.txt'), join(project, 'b.txt'))
    expect((await post('rename', { oldPath: 'a.txt', newPath: 'b.txt' })).status).toBe(409)
  })
})

describe('move onto an existing entry', () => {
  it('answers 409 also when that entry is a dead link', async () => {
    await mkdir(join(project, 'dir'))
    await symlink('none', join(project, 'dir/a.txt'))
    await writeFile(join(project, 'a.txt'), 'A')
    expect((await post('move', { sourcePath: 'a.txt', destDir: 'dir' })).status).toBe(409)
    expect(await readlink(join(project, 'dir/a.txt'))).toBe('none')
  })
})

describe('two files that go to one name at the same moment', () => {
  it.each(['move', 'rename'])('%s: the second answers 409 and keeps its file', async (action) => {
    for (const dir of ['a', 'b', 'to']) await mkdir(join(project, dir))
    for (const dir of ['a', 'b']) await writeFile(join(project, dir, 'x.txt'), dir)
    const answers = await Promise.all(['a', 'b'].map(dir => post(action, action === 'move'
      ? { sourcePath: `${dir}/x.txt`, destDir: 'to' }
      : { oldPath: `${dir}/x.txt`, newPath: 'to/x.txt' })))
    expect(answers.map(answer => answer.status).sort()).toEqual([200, 409])
    const kept = answers[0].status === 409 ? 'a' : 'b'
    expect(await readFile(join(project, kept, 'x.txt'), 'utf-8')).toBe(kept)
  })
})

describe('a name that is taken by another path to it, or by a new entry', () => {
  it('a link to the folder is the same target', async () => {
    for (const dir of ['a', 'b']) {
      await mkdir(join(project, dir))
      await writeFile(join(project, dir, 'x.txt'), dir)
    }
    await mkdir(join(project, 'to'))
    await symlink('to', join(project, 'alias'))
    const answers = await Promise.all([['a', 'to'], ['b', 'alias']].map(([dir, destDir]) => post('move', { sourcePath: `${dir}/x.txt`, destDir })))
    expect(answers.map(answer => answer.status).sort()).toEqual([200, 409])
  })

  it.each([
    ['a new file', () => post('create-file', { path: 'to/x.txt' })],
    ['a save of a deleted file', () => fileRoutes.request('/p/content?path=to/x.txt', { method: 'PUT', body: JSON.stringify({ content: 'saved' }) })],
  ])('%s and a move at the same moment: only one works', async (_, create) => {
    await mkdir(join(project, 'to'))
    for (let i = 0; i < 40; i++) {
      await writeFile(join(project, 'x.txt'), 'moved')
      const answers = await Promise.all(i % 2 ? [create(), post('move', { sourcePath: 'x.txt', destDir: 'to' })] : [post('move', { sourcePath: 'x.txt', destDir: 'to' }), create()])
      expect(answers.filter(answer => answer.ok)).toHaveLength(1)
      await rm(join(project, 'to/x.txt'))
    }
  })
})

describe('a save while another file takes the place of its file', () => {
  it('does not write over the other file', async () => {
    for (const dir of ['b', 'old']) await mkdir(join(project, dir))
    for (let i = 0; i < 60; i++) {
      await writeFile(join(project, 'x.txt'), 'x'.repeat(200_000))
      await writeFile(join(project, 'b/x.txt'), 'other')
      const { mtimeMs } = await stat(join(project, 'x.txt'))
      const save = fileRoutes.request('/p/content?path=x.txt', { method: 'PUT', body: JSON.stringify({ content: 'saved', baseRevision: mtimeMs }) })
      await new Promise(resolve => setTimeout(resolve, i % 4 / 4))
      await post('move', { sourcePath: 'x.txt', destDir: 'old' })
      await post('move', { sourcePath: 'b/x.txt', destDir: '' })
      await Promise.resolve(save).catch(() => null)
      expect(await readFile(join(project, 'x.txt'), 'utf-8')).toBe('other')
      await rm(join(project, 'old/x.txt'))
    }
  })
})

describe('a new file at a dead link', () => {
  it('answers 409 and writes nothing at the target', async () => {
    await symlink(join(outside, 'new.txt'), join(project, 'dead'))
    expect((await post('create-file', { path: 'dead' })).status).toBe(409)
    expect(await readdir(outside)).toEqual(['keep.txt'])
  })
})

describe('saves at the same moment', () => {
  it.each([['the same path', 'a.txt'], ['a link to it', 'alias.txt']])('keeps only the first of two with one base, through %s', async (_, second) => {
    await writeFile(join(project, 'a.txt'), 'base')
    await symlink('a.txt', join(project, 'alias.txt'))
    await utimes(join(project, 'a.txt'), 1000, 1000)
    const baseRevision = (await stat(join(project, 'a.txt'))).mtimeMs
    const save = (path: string, content: string) =>
      fileRoutes.request(`/p/content?path=${path}`, { method: 'PUT', body: JSON.stringify({ content, baseRevision }) })
    const answers = await Promise.all([save('a.txt', 'one'), save(second, 'two')])
    expect(answers.map(r => r.status).sort()).toEqual([200, 409])
    expect(await readFile(join(project, 'a.txt'), 'utf-8')).toBe(answers[0].status === 200 ? 'one' : 'two')
  })
})

describe('a project inside another one', () => {
  const both = (action: string, method: string, body: (path: string) => unknown) => Promise.all([['p', 'inner/'], ['inner', '']].map(async ([name, folder]) =>
    (await fileRoutes.request(`/${name}/${action.replace('FOLDER', folder!)}`, { method, body: JSON.stringify(body(folder!)) })).status))
  beforeEach(async () => {
    await mkdir(join(project, 'inner'))
    for (const name of ['a', 'b']) await writeFile(join(project, 'inner', name), name)
  })
  it('two saves of one file at the same moment: the second is a conflict', async () => {
    const { mtimeMs } = await stat(join(project, 'inner/a'))
    expect((await both('content?path=FOLDERa', 'PUT', folder => ({ content: `from ${folder}`, baseRevision: mtimeMs }))).sort()).toEqual([200, 409])
  })
  it('two renames to one free name at the same moment keep both files', async () => {
    const answers = await both('rename', 'POST', folder => ({ oldPath: `${folder}${folder ? 'a' : 'b'}`, newPath: `${folder}free` }))
    expect(answers.sort()).toEqual([200, 409])
    expect(await readdir(join(project, 'inner'))).toHaveLength(2)
  })
})

it('nothing makes the folder of a project again when it is gone', async () => {
  await rm(project, { recursive: true })
  await post('create-dir', { path: 'a' })
  await post('create-file', { path: 'b.txt' })
  await fileRoutes.request('/p/content?path=c.txt', { method: 'PUT', body: JSON.stringify({ content: 'c' }) })
  await expect(stat(project)).rejects.toThrow('ENOENT')
})

it('a new folder that hangs behind a link to another disk does not stop the saves of the project', async () => {
  otherDisk = { path: join(project, 'link'), dev: -2 }
  void post('create-dir', { path: 'link/new/hangs' })
  await new Promise(resolve => setTimeout(resolve, 100))
  expect((await post('create-file', { path: 'a.txt' })).status).toBe(200)
}, 3_000)

it('a write that hangs on one disk does not stop the saves on another', async () => {
  otherDisk = { path: outside, dev: -1 }
  void post('create-file', { path: 'hangs.txt' })
  await new Promise(resolve => setTimeout(resolve, 100))
  const save = fileRoutes.request('/other/content?path=keep.txt', { method: 'PUT', body: JSON.stringify({ content: 'new' }) })
  expect((await save).status).toBe(200)
  expect(await readFile(join(outside, 'keep.txt'), 'utf-8')).toBe('new')
}, 3_000)
