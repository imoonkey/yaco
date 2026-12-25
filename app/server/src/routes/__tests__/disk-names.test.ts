import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { basename, join } from 'path'

let project: string
vi.mock('../../lib/projects', () => ({
  loadProjects: () => Promise.resolve([{ name: 'p', path: project }]),
}))

const { gitRoutes } = await import('../git')
const { fileRoutes } = await import('../files')

const json = async (path: string) => (await gitRoutes.request(path)).json()
const paths = async () => (await json('/p/status')).changes.map((c: { path: string }) => c.path)
const file = (route: string, path: string) => json(`/p/${route}?path=${encodeURIComponent(path)}`)
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: project })
const nfd = 'résumé.md'.normalize('NFD')

const probe = mkdtempSync(join(tmpdir(), 'disk-names-'))
const ignoresCase = existsSync(join(tmpdir(), basename(probe).toUpperCase()))
rmSync(probe, { recursive: true })

// The disk of a Mac: it ignores the case and the Unicode form of a name, and git reports its own form.
describe.skipIf(!ignoresCase)('names on a disk that ignores the case', () => {
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'disk-names-'))
    git('init', '-q')
    writeFileSync(join(project, 'a.txt'), 'one\n')
    writeFileSync(join(project, nfd), 'one\n')
    mkdirSync(join(project, 'sub'))
    writeFileSync(join(project, 'sub', 's.txt'), 'one\n')
    git('add', '-A')
    git('commit', '-qm', 'init')
  })
  afterEach(() => rmSync(project, { recursive: true, force: true }))

  it('shows a change under the name on the disk after a rename that changes only the case', async () => {
    renameSync(join(project, 'a.txt'), join(project, 'A.txt'))
    renameSync(join(project, 'sub'), join(project, 'Sub'))
    writeFileSync(join(project, 'A.txt'), 'two\n')
    writeFileSync(join(project, 'Sub', 's.txt'), 'two\n')

    expect((await paths()).sort()).toEqual(['A.txt', 'Sub/s.txt'])
    for (const path of ['A.txt', 'Sub/s.txt']) {
      expect(await file('baseline', path)).toEqual({ content: 'one\n', exists: true })
      expect((await file('diff', path)).diff).toContain('-one\n+two')
    }
  })

  it('shows a staged edit that the working copy took back', async () => {
    writeFileSync(join(project, 'a.txt'), 'two\n')
    git('add', '-A')
    writeFileSync(join(project, 'a.txt'), 'one\n')
    renameSync(join(project, 'a.txt'), join(project, 'A.txt'))
    expect((await file('diff', 'A.txt')).diff).toContain('-one\n+two')
  })

  it('shows the name on the disk in a linked repository', async () => {
    const host = mkdtempSync(join(tmpdir(), 'disk-names-host-'))
    const linked = project
    try {
      symlinkSync(linked, join(host, 'plan'))
      renameSync(join(linked, 'a.txt'), join(linked, 'A.txt'))
      writeFileSync(join(linked, 'A.txt'), 'two\n')
      project = host
      expect(await paths()).toContain('plan/A.txt')
    } finally {
      project = linked
      rmSync(host, { recursive: true, force: true })
    }
  })

  it('shows a change under the Unicode form on the disk', async () => {
    writeFileSync(join(project, nfd), 'two\n')
    expect(await paths()).toEqual([nfd])
    expect((await file('diff', nfd)).diff).toContain('-one\n+two')
  })

  it.each(['', 'dossé'.normalize('NFD')])('shows only the changed lines of a file with a new decomposed name, in the project "%s"', async (folder) => {
    const root = project
    project = join(root, folder)
    try {
      const text = Array.from({ length: 20 }, (_, i) => `line ${i}\n`)
      const name = 'été.md'.normalize('NFD')
      mkdirSync(project, { recursive: true })
      writeFileSync(join(project, 'old.txt'), text.join(''))
      git('add', '-A')
      git('commit', '-qm', 'old')
      renameSync(join(project, 'old.txt'), join(project, name))
      writeFileSync(join(project, name), text.with(3, 'changed\n').join(''))
      git('add', '-A')
      expect((await json('/p/status')).changes).toEqual([{ path: name, status: 'M', from: 'old.txt' }])
      expect((await file('diff', name)).diff).toContain('-line 3\n+changed')
    } finally {
      project = root
    }
  })

  it('keeps the name of a deleted file, and lists a file in a new folder', async () => {
    rmSync(join(project, 'a.txt'))
    mkdirSync(join(project, 'New'))
    writeFileSync(join(project, 'New', 'f'), '')
    expect((await paths()).sort()).toEqual(['New/f', 'a.txt'])
  })

  it('cuts the folder of a project inside a repository, also in the other Unicode form', async () => {
    project = join(project, 'dossé'.normalize('NFD'))
    mkdirSync(project)
    writeFileSync(join(project, 'f.txt'), 'one\n')
    expect(await paths()).toEqual(['f.txt'])
    git('add', '-A')
    git('commit', '-qm', 'folder')
    writeFileSync(join(project, 'f.txt'), 'two\n')
    expect(await paths()).toEqual(['f.txt'])
    project = join(project, '..')
  })

  it('refuses the name of another hard link in another case', async () => {
    linkSync(join(project, 'a.txt'), join(project, 'b.txt'))
    const res = await fileRoutes.request('/p/rename', { method: 'POST', body: JSON.stringify({ oldPath: 'a.txt', newPath: 'B.txt' }) })
    expect(res.status).toBe(409)
  })

  it('renames a file to the same name in another case and Unicode form', async () => {
    const newPath = 'Résumé.md'.normalize('NFC')
    const res = await fileRoutes.request('/p/rename', { method: 'POST', body: JSON.stringify({ oldPath: nfd, newPath }) })
    expect(res.status).toBe(200)
    expect(readdirSync(project)).toContain(newPath)
  })
})
