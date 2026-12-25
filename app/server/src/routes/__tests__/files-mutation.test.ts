import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { link, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, utimes, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

let project: string
let outside: string
vi.mock('../../lib/projects', () => ({
  loadProjects: () => Promise.resolve([{ name: 'p', path: project }]),
}))

const { fileRoutes } = await import('../files')

const post = (action: string, body: unknown) =>
  fileRoutes.request(`/p/${action}`, { method: 'POST', body: JSON.stringify(body) })

beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), 'files-mutation-'))
  outside = await mkdtemp(join(tmpdir(), 'files-mutation-outside-'))
  await writeFile(join(outside, 'keep.txt'), 'keep')
  await symlink(outside, join(project, 'link'))
})
afterEach(async () => {
  await rm(project, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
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
