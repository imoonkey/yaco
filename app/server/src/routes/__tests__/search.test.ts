import { execFileSync } from 'child_process'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

let project: string
vi.mock('../../lib/projects', () => ({
  loadProjects: () => Promise.resolve([{ name: 'p', path: project }]),
}))

const { searchRoutes } = await import('../search')

const hasRg = (() => {
  try {
    execFileSync('rg', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

type Match = { type: string; file: string; matchedText: string; text: string }

async function search(q: string, extra = ''): Promise<{ body: string; matches: Match[] }> {
  const res = await searchRoutes.request(`/p/text?context=0&q=${encodeURIComponent(q)}${extra}`)
  const body = await res.text()
  const lines = body.trim().split('\n').map(line => JSON.parse(line) as Match)
  return { body, matches: lines.filter(line => line.type === 'match') }
}

describe.skipIf(!hasRg)('GET /:project/text', () => {
  beforeAll(async () => {
    project = await mkdtemp(join(tmpdir(), 'search-'))
    await writeFile(join(project, 'short.txt'), 'before target after\n')
    await writeFile(join(project, 'long.txt'), `${'汉字'.repeat(5_000)}${'marker;'.repeat(300)}${'x'.repeat(100_000)}\n`)
    await writeFile(join(project, 'word.txt'), `${'汉widget;'.repeat(300)} get ${'y'.repeat(300)}\n`)
    await writeFile(join(project, 'one-line.json'), '{"id":1},'.repeat(100_000))
    await writeFile(join(project, 'many.txt'), `needle ${'汉'.repeat(100)}\n`.repeat(4_000))
  })
  afterAll(() => rm(project, { recursive: true, force: true }))

  it('sends a short line whole', async () => {
    expect((await search('target')).matches).toEqual([
      expect.objectContaining({ matchedText: 'target', text: 'before target after' }),
    ])
  })

  it('gives the files in the order of their names', async () => {
    const names = Array.from({ length: 60 }, (_, i) => `f${String(i).padStart(2, '0')}.txt`)
    await mkdir(join(project, 'order'))
    for (const name of [...names].reverse()) await writeFile(join(project, 'order', name), 'sorted-word\n')
    expect((await search('sorted-word')).matches.map(({ file }) => file.split('/').pop())).toEqual(names)
  })

  it('is silent when the client goes before the end', async () => {
    const rejected = vi.fn()
    process.on('unhandledRejection', rejected)
    try {
      const reader = (await searchRoutes.request('/p/text?context=0&q=needle')).body!.getReader()
      await reader.read()
      await reader.cancel()
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(rejected).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', rejected)
    }
  })

  it('does not use the ripgrep config of the user', async () => {
    const config = join(project, '.ripgreprc')
    await writeFile(config, '--glob=!short.txt\n')
    vi.stubEnv('RIPGREP_CONFIG_PATH', config)
    try {
      expect((await search('before target')).matches).toHaveLength(1)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('sends the part of a long line around each match', async () => {
    const { body, matches } = await search('marker')
    expect(matches).toHaveLength(300)
    expect(matches.every(m => m.text.includes('marker'))).toBe(true)
    expect(matches[0].text.startsWith('汉字')).toBe(true)
    expect(body.length).toBeLessThan(300 * 1_000)
  })

  it('cuts the line around the word that matched, not around an earlier part of a word', async () => {
    const { matches } = await search('get', '&wholeWord=true')
    expect(matches).toHaveLength(1)
    expect(matches[0].text).toContain(' get y')
  })

  it('cuts a match that is itself a long text', async () => {
    const { body, matches } = await search('marker.*', '&regex=true')
    expect(matches[0].text).toContain(matches[0].matchedText)
    expect(body.length).toBeLessThan(2_000)
  })

  it('stops at the limit also inside one line', async () => {
    const { matches, body } = await search('"id"')
    expect(matches).toHaveLength(5_000)
    expect(JSON.parse(body.trim().split('\n').at(-1)!)).toMatchObject({ type: 'done', matchCount: 5_000, capped: true })
  })

  it('ends well with a folder that it cannot read, and tells why when there is no match', async () => {
    const closed = join(project, 'closed')
    await mkdir(closed)
    await chmod(closed, 0)
    const types = async (q: string) => (await search(q)).body.trim().split('\n').map(line => (JSON.parse(line) as Match).type)
    try {
      expect(await types('before target')).toEqual(['match', 'done'])
      expect(await types('not in any file')).toEqual(['error'])
    } finally {
      await rm(closed, { recursive: true })
    }
  })

  it('keeps a character that lies across two chunks of the output', async () => {
    const { body, matches } = await search('needle')
    expect(matches).toHaveLength(4_000)
    expect(body).not.toContain('\ufffd')
  })
})
