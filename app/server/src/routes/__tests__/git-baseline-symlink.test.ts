import { describe, it, expect, vi, beforeAll } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { oldGitDir } from '../../../../../cli/test/helpers/old-git'

// Real git + real fs (no child_process mock) — proves the baseline endpoint
// reads a symlink target's HEAD blob, not the link text. Only the project
// registry is stubbed so the route resolves our temp repo.
let repo: string
let outside: string
vi.mock('../../lib/projects', () => ({
  loadProjects: () => Promise.resolve([{ name: 'p', path: repo }]),
}))

const { gitRoutes } = await import('../git')
const { getColocatedRepos } = await import('../../lib/colocatedRepos')
const { buildSearchIndex } = await import('../../lib/search-index')
const { listRegisteredWorktrees } = await import('../../lib/worktree')

function baseline(path: string) {
  return gitRoutes.request(`/p/baseline?path=${encodeURIComponent(path)}`)
}

it.each(['this git', 'a git before 2.38'])('runs no program that a folder of the repository names: %s', async (version) => {
  // Plain files in the layout of a git directory: git takes the folder for a repository.
  const root = mkdtempSync(join(tmpdir(), 'baseline-layout-'))
  repo = root
  if (version !== 'this git') vi.stubEnv('PATH', `${oldGitDir(root)}:${process.env.PATH}`)
  const folder = join(root, 'docs')
  for (const dir of ['objects', 'refs/heads']) mkdirSync(join(folder, dir), { recursive: true })
  writeFileSync(join(folder, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(folder, 'refs/heads/main'), `${'1'.repeat(40)}\n`)
  writeFileSync(join(folder, 'program.sh'), `#!/bin/sh\ntouch '${join(root, 'ran')}'\nexit 1\n`, { mode: 0o755 })
  writeFileSync(join(folder, 'config'), `[core]
repositoryformatversion = 1
bare = false
worktree = .
[extensions]
partialClone = origin
[remote "origin"]
url = ${root}
promisor = true
uploadpack = ${join(folder, 'program.sh')}
`)
  execFileSync('git', ['init', '-q'], { cwd: root })

  expect(await (await baseline('docs/config')).json()).toEqual({ content: '', exists: false })
  expect(existsSync(join(root, 'ran'))).toBe(false)

  // The folder is the project itself, and each read of the index would start the program.
  repo = folder
  writeFileSync(join(folder, 'config'), `[core]
repositoryformatversion = 0
bare = false
worktree = .
fsmonitor = ${join(folder, 'program.sh')}
`)
  await gitRoutes.request('/p/status')
  await getColocatedRepos(folder)
  await buildSearchIndex(folder, true)
  expect(await listRegisteredWorktrees(folder)).toEqual([])
  expect(existsSync(join(root, 'ran'))).toBe(false)
  vi.unstubAllEnvs()
})

describe('GET /:project/baseline — real git, symlinks', () => {
  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'baseline-repo-'))
    outside = mkdtempSync(join(tmpdir(), 'baseline-outside-'))
    const g = (...a: string[]) => execFileSync('git', a, { cwd: repo })
    g('init', '-q')
    g('config', 'user.email', 't@t')
    g('config', 'user.name', 't')

    mkdirSync(join(repo, 'src'))
    writeFileSync(join(repo, 'src', 'real.txt'), 'line1\nline2\nline3\n')
    symlinkSync(join('src', 'real.txt'), join(repo, 'in-repo.txt'))

    // Symlink to a file that exists but lives outside any git repo.
    writeFileSync(join(outside, 'stray.txt'), 'stray\n')
    symlinkSync(join(outside, 'stray.txt'), join(repo, 'out-of-repo.txt'))

    g('add', '-A')
    g('commit', '-qm', 'init')
  })

  it('returns the symlink target content, not the link text', async () => {
    const res = await baseline('in-repo.txt')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ content: 'line1\nline2\nline3\n', exists: true })
  })

  it('still returns real content for a plain tracked file', async () => {
    const res = await baseline('src/real.txt')
    expect(await res.json()).toEqual({ content: 'line1\nline2\nline3\n', exists: true })
  })

  it('reports a missing baseline when the target is outside any git repo', async () => {
    const res = await baseline('out-of-repo.txt')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ content: '', exists: false })
  })
})
