import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, readFile, stat, mkdir, writeFile, symlink, readdir } from 'fs/promises'
import { existsSync, readdirSync, readlinkSync } from 'fs'
import { execFileSync } from 'child_process'
import { basename, join } from 'path'
import { tmpdir } from 'os'

vi.mock('../../lib/constants', async (original) => ({ ...await original<typeof import('../../lib/constants')>(), SEARCH_INDEX_BUDGET: 50 }))

// Mock loadProjects to return a test project pointing to our temp dir
let testProjectPath: string
vi.mock('../../lib/projects', () => ({
  loadProjects: () => Promise.resolve([{ name: 'test-project', path: testProjectPath }]),
}))

// Import the file routes (after mocks are set up)
const { fileRoutes } = await import('../files')
const { clearColocatedReposCache } = await import('../../lib/colocatedRepos')
const { FILE_SIZE_LIMIT, RAW_FILE_SIZE_LIMIT, SEARCH_INDEX_BUDGET } = await import('../../lib/constants')

describe('POST /:project/create-file', () => {
  beforeEach(async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'workflow-test-'))
  })
  afterEach(async () => {
    await rm(testProjectPath, { recursive: true, force: true })
  })

  it('creates a file at the project root', async () => {
    const res = await fileRoutes.request('/test-project/create-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'hello.txt' }),
    })
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json).toEqual({ path: 'hello.txt' })

    // Verify file on disk
    const absPath = join(testProjectPath, 'hello.txt')
    expect(existsSync(absPath)).toBe(true)
    expect(await readFile(absPath, 'utf-8')).toBe('')
  })

  it('creates a file inside a subdirectory (mkdir -p)', async () => {
    const res = await fileRoutes.request('/test-project/create-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'src/components/Button.tsx' }),
    })
    expect(res.status).toBe(200)
    expect(existsSync(join(testProjectPath, 'src/components/Button.tsx'))).toBe(true)
  })

  it('returns 400 for empty path', async () => {
    const res = await fileRoutes.request('/test-project/create-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '' }),
    })
    expect(res.status).toBe(400)
  })

  it('returns 400 for path with ..', async () => {
    const res = await fileRoutes.request('/test-project/create-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '../escape.txt' }),
    })
    expect(res.status).toBe(400)
  })

  it('returns 409 if file already exists', async () => {
    // Create first
    await fileRoutes.request('/test-project/create-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'exists.txt' }),
    })
    // Try again
    const res = await fileRoutes.request('/test-project/create-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'exists.txt' }),
    })
    expect(res.status).toBe(409)
  })

  it('returns 404 for unknown project', async () => {
    const res = await fileRoutes.request('/nonexistent/create-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'test.txt' }),
    })
    expect(res.status).toBe(404)
  })

  it('creates a file when project path has a trailing slash (regression)', async () => {
    // Regression: projects.json sometimes stores paths with trailing /;
    // validateNewPath's startsWith(projectPath + '/') check double-slashed
    // and rejected all writes.
    const baseDir = testProjectPath
    testProjectPath = baseDir + '/'
    const res = await fileRoutes.request('/test-project/create-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'doc/trailing.txt' }),
    })
    expect(res.status).toBe(200)
    expect(existsSync(join(baseDir, 'doc/trailing.txt'))).toBe(true)
  })
})

describe('POST /:project/create-dir', () => {
  beforeEach(async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'workflow-test-'))
  })
  afterEach(async () => {
    await rm(testProjectPath, { recursive: true, force: true })
  })

  it('creates a directory at the project root', async () => {
    const res = await fileRoutes.request('/test-project/create-dir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'new-folder' }),
    })
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json).toEqual({ path: 'new-folder' })

    const absPath = join(testProjectPath, 'new-folder')
    expect(existsSync(absPath)).toBe(true)
    expect((await stat(absPath)).isDirectory()).toBe(true)
  })

  it('creates nested directories', async () => {
    const res = await fileRoutes.request('/test-project/create-dir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'a/b/c' }),
    })
    expect(res.status).toBe(200)
    expect(existsSync(join(testProjectPath, 'a/b/c'))).toBe(true)
  })

  it('returns 400 for path traversal', async () => {
    const res = await fileRoutes.request('/test-project/create-dir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '../outside' }),
    })
    expect(res.status).toBe(400)
  })

  it('returns 409 if directory already exists', async () => {
    await fileRoutes.request('/test-project/create-dir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'exists-dir' }),
    })
    const res = await fileRoutes.request('/test-project/create-dir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'exists-dir' }),
    })
    expect(res.status).toBe(409)
  })
})

describe('GET /:project/search-index — symlinked directories', () => {
  beforeEach(async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'workflow-test-'))
    execFileSync('git', ['init', '-q'], { cwd: testProjectPath })
    execFileSync('git', ['config', 'user.email', 'test@test'], { cwd: testProjectPath })
    execFileSync('git', ['config', 'user.name', 'test'], { cwd: testProjectPath })
  })
  afterEach(async () => {
    await rm(testProjectPath, { recursive: true, force: true })
  })

  async function fetchIndex(): Promise<{ name: string; path: string; type: string }[]> {
    const res = await fileRoutes.request('/test-project/search-index')
    expect(res.status).toBe(200)
    return res.json()
  }

  it('indexes files inside a top-level directory symlink', async () => {
    // External target dir with a file; symlinked from project root
    const target = await mkdtemp(join(tmpdir(), 'workflow-target-'))
    try {
      await writeFile(join(target, 'inside.txt'), 'hi')
      await symlink(target, join(testProjectPath, 'linked'))

      const entries = await fetchIndex()
      const paths = entries.map(e => e.path)
      expect(paths).toContain('linked/inside.txt')
    } finally {
      await rm(target, { recursive: true, force: true })
    }
  })

  it('stops in a linked directory at the limit of the index', async () => {
    const target = await mkdtemp(join(tmpdir(), 'workflow-target-'))
    try {
      await Promise.all(Array.from({ length: SEARCH_INDEX_BUDGET + 5 }, (_, i) => writeFile(join(target, `${i}`), '')))
      await symlink(target, join(testProjectPath, 'linked'))
      await writeFile(join(testProjectPath, 'own.txt'), '')
      const linked = (await fetchIndex()).filter(e => e.path.startsWith('linked/'))
      expect(linked).toHaveLength(SEARCH_INDEX_BUDGET)
    } finally {
      await rm(target, { recursive: true, force: true })
    }
  })

  it('does not double-count top-level file symlinks (git already lists them)', async () => {
    // Real file outside the project, symlinked in. git ls-files lists the symlink
    // entry itself; the walker must not add it as a separate file.
    const targetDir = await mkdtemp(join(tmpdir(), 'workflow-target-'))
    try {
      const targetFile = join(targetDir, 'data.txt')
      await writeFile(targetFile, 'hi')
      await symlink(targetFile, join(testProjectPath, 'shortcut.txt'))
      execFileSync('git', ['add', '-A'], { cwd: testProjectPath })

      const entries = await fetchIndex()
      const matches = entries.filter(e => e.path === 'shortcut.txt')
      expect(matches).toHaveLength(1)
    } finally {
      await rm(targetDir, { recursive: true, force: true })
    }
  })

  it('lists a file with a conflict once, and an untracked repository only as a folder', async () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: testProjectPath, stdio: 'pipe' })
    const commit = async (text: string) => {
      await writeFile(join(testProjectPath, 'both.txt'), text)
      git('add', '.')
      git('commit', '-q', '-m', text)
    }
    await commit('base')
    git('checkout', '-q', '-b', 'side')
    await commit('side')
    git('checkout', '-q', '-')
    await commit('main')
    expect(() => git('merge', 'side')).toThrow()
    await mkdir(join(testProjectPath, 'n/inner'), { recursive: true })
    execFileSync('git', ['init', '-q', join(testProjectPath, 'n/inner')])
    git('-C', 'n/inner', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x')

    expect((await fetchIndex()).map(e => `${e.type} ${e.path}`).sort()).toEqual(['dir n', 'dir n/inner', 'file both.txt'])
  })

  it('terminates on a self-referential symlink (loop -> .)', async () => {
    await symlink('.', join(testProjectPath, 'loop'))
    const entries = await Promise.race([
      fetchIndex(),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000)),
    ])
    // Walker should not recurse into the loop; loop/loop/loop... must not appear
    const looped = entries.filter(e => e.path.startsWith('loop/loop'))
    expect(looped).toHaveLength(0)
  })

  it('terminates on a mutual symlink cycle (a -> b, b -> a)', async () => {
    const targetA = await mkdtemp(join(tmpdir(), 'workflow-cycle-a-'))
    const targetB = await mkdtemp(join(tmpdir(), 'workflow-cycle-b-'))
    try {
      // a contains a symlink "to-b" -> targetB; b contains "to-a" -> targetA
      await symlink(targetB, join(targetA, 'to-b'))
      await symlink(targetA, join(targetB, 'to-a'))
      await writeFile(join(targetA, 'a.txt'), '')
      await writeFile(join(targetB, 'b.txt'), '')
      await symlink(targetA, join(testProjectPath, 'aliased'))

      const entries = await Promise.race([
        fetchIndex(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000)),
      ])
      const paths = entries.map(e => e.path)
      // Cycle must terminate; we should see one full traversal but not infinite nesting
      expect(paths).toContain('aliased/a.txt')
      expect(paths.some(p => p.includes('to-b/to-a/to-b'))).toBe(false)
    } finally {
      await rm(targetA, { recursive: true, force: true })
      await rm(targetB, { recursive: true, force: true })
    }
  })

  it('indexes both of two top-level symlinks pointing to the same target', async () => {
    // Per-recursion-path ancestor tracking: distinct top-level aliases should both work
    const target = await mkdtemp(join(tmpdir(), 'workflow-shared-'))
    try {
      await writeFile(join(target, 'x.txt'), '')
      await symlink(target, join(testProjectPath, 'one'))
      await symlink(target, join(testProjectPath, 'two'))
      const entries = await fetchIndex()
      const paths = entries.map(e => e.path)
      expect(paths).toContain('one/x.txt')
      expect(paths).toContain('two/x.txt')
    } finally {
      await rm(target, { recursive: true, force: true })
    }
  })
})

describe('the file tree', () => {
  beforeEach(async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'workflow-tree-'))
  })
  afterEach(async () => {
    await rm(testProjectPath, { recursive: true, force: true })
  })

  it('gives the nodes of the root and of a folder, with their path from the root', async () => {
    await mkdir(join(testProjectPath, 'src/out'), { recursive: true })
    await writeFile(join(testProjectPath, 'src/a.log'), '')
    await writeFile(join(testProjectPath, 'src/b.ts'), '')
    await writeFile(join(testProjectPath, '.gitignore'), 'out/\n*.log\n')
    expect(await (await fileRoutes.request('/test-project')).text()).toBe(JSON.stringify([
      { name: 'src', path: 'src', type: 'dir', children: [] },
      { name: '.gitignore', path: '.gitignore', type: 'file' },
    ]))
    expect(await (await fileRoutes.request('/test-project/children?dir=src')).text()).toBe(JSON.stringify([
      { name: 'out', path: 'src/out', type: 'dir', children: [], gitignored: true },
      { name: 'a.log', path: 'src/a.log', type: 'file', gitignored: true },
      { name: 'b.ts', path: 'src/b.ts', type: 'file' },
    ]))
  })
})

describe('GET /:project/search-index — colocated repos', () => {
  beforeEach(async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'workflow-test-'))
    execFileSync('git', ['init', '-q'], { cwd: testProjectPath })
    execFileSync('git', ['config', 'user.email', 'test@test'], { cwd: testProjectPath })
    execFileSync('git', ['config', 'user.name', 'test'], { cwd: testProjectPath })
    clearColocatedReposCache()
  })
  afterEach(async () => {
    clearColocatedReposCache()
    await rm(testProjectPath, { recursive: true, force: true })
  })

  async function fetchIndex(): Promise<{ name: string; path: string; type: string }[]> {
    const res = await fileRoutes.request('/test-project/search-index')
    expect(res.status).toBe(200)
    return res.json()
  }

  /** Create an in-place colocated repo under the host, excluded via the host's
   *  info/exclude (the shape `yaco plan init` produces). */
  function makeColocatedRepo(name: string) {
    const dir = join(testProjectPath, name)
    execFileSync('git', ['init', '-q', dir])
    execFileSync('git', ['config', 'user.email', 'test@test'], { cwd: dir })
    execFileSync('git', ['config', 'user.name', 'test'], { cwd: dir })
    // Neutralize any global gitignore so plan/ isn't hidden from the host's
    // ls-files --others query. (Detection itself uses ls-files -z without
    // --others, so global excludes don't affect it; per-test info/exclude keeps
    // plan/ out of the host index.)
    execFileSync('git', ['config', 'core.excludesFile', ''], { cwd: testProjectPath })
    return dir
  }

  it('indexes files inside an info/excluded colocated repo (the v1 blocker)', async () => {
    const plan = makeColocatedRepo('plan')
    await writeFile(join(plan, 'foo.md'), '# foo')
    execFileSync('git', ['add', '-A'], { cwd: plan })
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: plan })
    await writeFile(join(plan, 'bar.md'), '# bar') // untracked but not ignored
    await writeFile(join(testProjectPath, '.git', 'info', 'exclude'), '/plan/\n')

    const paths = (await fetchIndex()).map(e => e.path)
    expect(paths).toContain('plan/foo.md')
    expect(paths).toContain('plan/bar.md')
    // The dir node is derived too (undimmed in the tree elsewhere).
    expect(paths).toContain('plan')
  })

  it("honors the colocated repo's own .gitignore (hides logs/locks)", async () => {
    const plan = makeColocatedRepo('plan')
    await writeFile(join(plan, '.gitignore'), '*.log\n*.lock\n')
    await writeFile(join(plan, 'keep.md'), 'k')
    await writeFile(join(plan, 'poll.log'), 'noise')
    await writeFile(join(plan, 'session.lock'), 'x')
    await writeFile(join(testProjectPath, '.git', 'info', 'exclude'), '/plan/\n')

    const paths = (await fetchIndex()).map(e => e.path)
    expect(paths).toContain('plan/keep.md')
    expect(paths).not.toContain('plan/poll.log')
    expect(paths).not.toContain('plan/session.lock')
  })

  it("keeps a plan's ignored files out when .yaco is a symlink (no re-walk of the repo)", async () => {
    await mkdir(join(testProjectPath, 'data', 'yaco'), { recursive: true })
    await symlink(join('data', 'yaco'), join(testProjectPath, '.yaco'))
    const plan = makeColocatedRepo('data/yaco/plan')
    await writeFile(join(plan, '.gitignore'), '*.log\n')
    await writeFile(join(plan, 'keep.md'), 'k')
    await writeFile(join(plan, 'hidden.log'), 'noise')
    await mkdir(join(testProjectPath, 'data', 'yaco', 'notes'), { recursive: true })
    await writeFile(join(testProjectPath, 'data', 'yaco', 'notes', 'n.md'), 'n')
    await writeFile(join(testProjectPath, '.git', 'info', 'exclude'), '/.yaco/plan\n/data/\n')

    const paths = (await fetchIndex()).map(e => e.path)
    expect(paths).toContain('.yaco/plan/keep.md')
    expect(paths).not.toContain('.yaco/plan/hidden.log')
    // Recovery of the symlink's other contents still works.
    expect(paths).toContain('.yaco/notes/n.md')
  })

  it('does not double-list a colocated file (single seen-set)', async () => {
    const plan = makeColocatedRepo('plan')
    await writeFile(join(plan, 'foo.md'), '# foo')
    await writeFile(join(testProjectPath, '.git', 'info', 'exclude'), '/plan/\n')

    const entries = await fetchIndex()
    expect(entries.filter(e => e.path === 'plan/foo.md')).toHaveLength(1)
  })

  it('orders host entries before colocated entries deterministically', async () => {
    await writeFile(join(testProjectPath, 'host.md'), 'h')
    execFileSync('git', ['add', '-A'], { cwd: testProjectPath })
    const plan = makeColocatedRepo('plan')
    await writeFile(join(plan, 'foo.md'), '# foo')
    await writeFile(join(testProjectPath, '.git', 'info', 'exclude'), '/plan/\n')

    const paths = (await fetchIndex()).map(e => e.path)
    expect(paths.indexOf('host.md')).toBeLessThan(paths.indexOf('plan/foo.md'))
  })
})

describe('GET /:project — colocated-repo tree badge', () => {
  beforeEach(async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'workflow-test-'))
    execFileSync('git', ['init', '-q'], { cwd: testProjectPath })
    execFileSync('git', ['config', 'user.email', 'test@test'], { cwd: testProjectPath })
    execFileSync('git', ['config', 'user.name', 'test'], { cwd: testProjectPath })
    execFileSync('git', ['config', 'core.excludesFile', ''], { cwd: testProjectPath })
    clearColocatedReposCache()
  })
  afterEach(async () => {
    clearColocatedReposCache()
    await rm(testProjectPath, { recursive: true, force: true })
  })

  /** Create an in-place colocated repo under the host (own git repo). The caller is
   *  responsible for excluding it from the host index via .git/info/exclude. */
  function makeColocatedRepo(name: string) {
    const dir = join(testProjectPath, name)
    execFileSync('git', ['init', '-q', dir])
    execFileSync('git', ['config', 'user.email', 'test@test'], { cwd: dir })
    execFileSync('git', ['config', 'user.name', 'test'], { cwd: dir })
    return dir
  }

  async function fetchRoot(): Promise<{ name: string; path: string; type: string; colocated?: true; gitignored?: true }[]> {
    const res = await fileRoutes.request('/test-project')
    expect(res.status).toBe(200)
    return res.json()
  }

  it('flags a colocated repo root dir with colocated:true (and keeps it undimmed)', async () => {
    makeColocatedRepo('plan')
    await writeFile(join(testProjectPath, '.git', 'info', 'exclude'), '/plan/\n')

    const nodes = await fetchRoot()
    const plan = nodes.find(n => n.path === 'plan')
    expect(plan).toBeDefined()
    expect(plan?.colocated).toBe(true)
    // Colocated repos must stay undimmed (not gitignored).
    expect(plan?.gitignored).toBeUndefined()
  })

  it('does not flag a plain (non-repo) directory', async () => {
    makeColocatedRepo('plan')
    await mkdir(join(testProjectPath, 'src'))
    await writeFile(join(testProjectPath, 'src', 'a.txt'), 'a')
    await writeFile(join(testProjectPath, '.git', 'info', 'exclude'), '/plan/\n')

    const nodes = await fetchRoot()
    expect(nodes.find(n => n.path === 'plan')?.colocated).toBe(true)
    expect(nodes.find(n => n.path === 'src')?.colocated).toBeUndefined()
  })

  it('does not flag a nested directory listed via /children', async () => {
    makeColocatedRepo('plan')
    // A normal nested dir that happens to share the colocated repo's name.
    await mkdir(join(testProjectPath, 'src', 'plan'), { recursive: true })
    await writeFile(join(testProjectPath, 'src', 'plan', 'a.txt'), 'a')
    await writeFile(join(testProjectPath, '.git', 'info', 'exclude'), '/plan/\n')

    const res = await fileRoutes.request('/test-project/children?dir=src')
    expect(res.status).toBe(200)
    const children: { path: string; colocated?: true }[] = await res.json()
    const nested = children.find(n => n.path === 'src/plan')
    expect(nested).toBeDefined()
    expect(nested?.colocated).toBeUndefined()
  })

  it('flags a private .yaco/plan at depth 2 when /children lists .yaco', async () => {
    makeColocatedRepo('.yaco/plan')
    await writeFile(join(testProjectPath, '.git', 'info', 'exclude'), '/.yaco/plan\n')

    const nodes = await fetchRoot()
    expect(nodes.find(n => n.path === '.yaco')?.colocated).toBeUndefined()

    const res = await fileRoutes.request('/test-project/children?dir=.yaco')
    expect(res.status).toBe(200)
    const children: { path: string; colocated?: true; gitignored?: true }[] = await res.json()
    const plan = children.find(n => n.path === '.yaco/plan')
    expect(plan?.colocated).toBe(true)
    expect(plan?.gitignored).toBeUndefined()
  })
})

describe('content vs raw size limits', () => {
  // Locks the contract the HTML preview relies on: a file over the 1 MB content
  // cap is rejected by /content (413) but still served whole by /raw, so large
  // self-contained HTML can preview from raw bytes.
  beforeEach(async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'workflow-test-'))
  })
  afterEach(async () => {
    await rm(testProjectPath, { recursive: true, force: true })
  })

  it('rejects an over-cap file on /content but serves it whole on /raw', async () => {
    const big = 'a'.repeat(FILE_SIZE_LIMIT + 1)
    await writeFile(join(testProjectPath, 'big.html'), big)

    const content = await fileRoutes.request('/test-project/content?path=big.html')
    expect(content.status).toBe(413)

    const raw = await fileRoutes.request('/test-project/raw?path=big.html')
    expect(raw.status).toBe(200)
    expect((await raw.text()).length).toBe(big.length)
    // Security guard: HTML must NOT be served as text/html, or GET /raw?path=…html
    // would render attacker-authored HTML on the app origin in a normal tab.
    expect(raw.headers.get('content-type')).toBe('application/octet-stream')
  })
})

describe('entries and bytes that are no text file', () => {
  beforeEach(async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'workflow-test-'))
  })
  afterEach(async () => {
    await rm(testProjectPath, { recursive: true, force: true })
  })

  const save = (path: string, content: string) =>
    fileRoutes.request(`/test-project/content?path=${path}`, { method: 'PUT', body: JSON.stringify({ content }) })

  it.each(['pipe', 'dir'])('answers 400 for a read or a save of a %s', async (path) => {
    execFileSync('mkfifo', [join(testProjectPath, 'pipe')])
    await mkdir(join(testProjectPath, 'dir'))
    expect((await fileRoutes.request(`/test-project/raw?path=${path}`)).status).toBe(400)
    expect((await fileRoutes.request(`/test-project/content?path=${path}`)).status).toBe(400)
    expect((await save(path, 'x')).status).toBe(400)
  })

  it('gives the text of a CRLF file with plain line ends, and keeps CRLF at a save', async () => {
    const path = join(testProjectPath, 'dos.txt')
    const read = async () => (await (await fileRoutes.request('/test-project/content?path=dos.txt')).json()).content
    await writeFile(path, 'a\r\nb\r\n')
    expect(await read()).toBe('a\nb\n')
    await save('dos.txt', 'a\nB\nc\r\n')
    expect(await readFile(path, 'utf-8')).toBe('a\r\nB\r\nc\r\n')
    await writeFile(path, 'a\r\nb\n')
    expect(await read()).toBe('a\r\nb\n')
    await save('dos.txt', 'a\nb\n')
    expect(await readFile(path, 'utf-8')).toBe('a\nb\n')
  })

  it('takes a name with two dots in it', async () => {
    const res = await fileRoutes.request('/test-project/create-file', { method: 'POST', body: JSON.stringify({ path: 'app/[...slug]/page.tsx' }) })
    expect(res.status).toBe(200)
  })

  it('keeps the bytes of a file that is not UTF-8', async () => {
    const path = join(testProjectPath, 'latin1.txt')
    const bytes = Buffer.from('caf\xe9', 'latin1')
    await writeFile(path, bytes)
    const read = async (name: string) => (await fileRoutes.request(`/test-project/content?path=${name}`)).json()
    expect(await read('latin1.txt')).toMatchObject({ content: 'caf\ufffd', readOnly: true })
    expect((await save('latin1.txt', 'caf\ufffd!')).status).toBe(415)
    expect(await readFile(path)).toEqual(bytes)
  })
})

describe('PUT /:project/content of a file that is not there', () => {
  let outside: string
  beforeEach(async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'workflow-test-'))
    outside = await mkdtemp(join(tmpdir(), 'workflow-outside-'))
  })
  afterEach(async () => {
    await rm(testProjectPath, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  })
  const save = (path: string) => fileRoutes.request(`/test-project/content?path=${encodeURIComponent(path)}`,
    { method: 'PUT', body: JSON.stringify({ content: 'mine', baseRevision: 5 }) })

  it('creates the file and its folder', async () => {
    const res = await save('gone/a.ts')
    expect(res.status).toBe(201)
    expect(await readFile(join(testProjectPath, 'gone/a.ts'), 'utf-8')).toBe('mine')
    expect((await res.json()).revision).toBe((await stat(join(testProjectPath, 'gone/a.ts'))).mtimeMs)
    expect((await save('gone/a.ts')).status).toBe(409)
  })

  it('creates nothing outside the project', async () => {
    await symlink(join(outside, 'target'), join(testProjectPath, 'dead'))
    expect((await save('dead')).status).toBe(404)
    expect((await save(`../${basename(outside)}/up.ts`)).status).toBe(404)
    expect(await readdir(outside)).toEqual([])
  })
})

describe('GET /:project/raw SVG', () => {
  beforeEach(async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'raw-svg-'))
  })
  afterEach(async () => {
    await rm(testProjectPath, { recursive: true, force: true })
  })

  it('is sandboxed, because an SVG that opens as a page can run scripts', async () => {
    await writeFile(join(testProjectPath, 'a.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    const res = await fileRoutes.request('/test-project/raw?path=a.svg')
    expect(res.headers.get('content-type')).toBe('image/svg+xml')
    expect(res.headers.get('content-security-policy')).toBe('sandbox')
  })
})

describe('GET /:project/raw video', () => {
  beforeEach(async () => {
    testProjectPath = await mkdtemp(join(tmpdir(), 'workflow-test-'))
    await writeFile(join(testProjectPath, 'clip.mp4'), '0123456789')
  })
  afterEach(async () => {
    await rm(testProjectPath, { recursive: true, force: true })
  })

  const get = (range?: string) =>
    fileRoutes.request('/test-project/raw?path=clip.mp4', range ? { headers: { Range: range } } : undefined)

  it('serves the whole file as video/mp4 and advertises range support', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('video/mp4')
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(res.headers.get('content-length')).toBe('10')
    expect(await res.text()).toBe('0123456789')
  })

  it.each([
    ['bytes=2-5', '2345', 'bytes 2-5/10'],
    ['bytes=7-', '789', 'bytes 7-9/10'],
    ['bytes=-3', '789', 'bytes 7-9/10'],
    ['bytes=8-99', '89', 'bytes 8-9/10'],
  ])('serves %s as partial content', async (range, body, contentRange) => {
    const res = await get(range)
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe(contentRange)
    expect(res.headers.get('content-length')).toBe(String(body.length))
    expect(await res.text()).toBe(body)
  })

  it.each(['bytes=10-', 'bytes=5-2', 'bytes=-', 'items=0-1'])('rejects %s with 416', async (range) => {
    const res = await get(range)
    expect(res.status).toBe(416)
    expect(res.headers.get('content-range')).toBe('bytes */10')
  })

  it.skipIf(process.platform !== 'linux')('answers HEAD with the size and leaves no file open', async () => {
    const path = join(testProjectPath, 'clip.mp4')
    await writeFile(path, Buffer.alloc(1_000_000))
    for (const [headers, size] of [[undefined, '1000000'], [{ Range: 'bytes=0-499999' }, '500000']] as const) {
      const res = await fileRoutes.request('/test-project/raw?path=clip.mp4', { method: 'HEAD', headers })
      expect(res.headers.get('content-length')).toBe(size)
    }
    await new Promise(resolve => setTimeout(resolve, 100))
    const open = readdirSync('/proc/self/fd').filter((fd) => {
      try { return readlinkSync(`/proc/self/fd/${fd}`) === path } catch { return false }
    })
    expect(open).toEqual([])
  })

  it('serves video past the raw size cap that still bounds other files', async () => {
    const big = Buffer.alloc(RAW_FILE_SIZE_LIMIT + 1)
    await writeFile(join(testProjectPath, 'big.mp4'), big)
    await writeFile(join(testProjectPath, 'big.png'), big)

    const video = await fileRoutes.request('/test-project/raw?path=big.mp4', { headers: { Range: 'bytes=0-0' } })
    expect(video.status).toBe(206)
    expect(video.headers.get('content-range')).toBe(`bytes 0-0/${RAW_FILE_SIZE_LIMIT + 1}`)

    const image = await fileRoutes.request('/test-project/raw?path=big.png')
    expect(image.status).toBe(413)
  })
})
