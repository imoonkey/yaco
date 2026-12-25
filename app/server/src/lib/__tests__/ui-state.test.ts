import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { chmod, mkdtemp, readFile, rm, mkdir } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'

const { homeDir } = vi.hoisted(() => ({ homeDir: { value: '' } }))

vi.mock('os', async (orig) => {
  const actual = await orig<typeof import('os')>()
  return { ...actual, homedir: () => homeDir.value, tmpdir: actual.tmpdir }
})

homeDir.value = await mkdtemp(join(tmpdir(), 'workflow-ui-state-test-'))
await mkdir(join(homeDir.value, '.yaco'), { recursive: true })

const {
  getPinnedSessions,
  setPinnedSessions,
  renamePinnedSessions,
  getUnreadWatermarks,
  mergeUnreadWatermarks,
  getDismissedActGenerations,
  addDismissedActGeneration,
  removeDismissedActGenerations,
} = await import('../ui-state')

const uiStateDir = join(homeDir.value, '.yaco', 'ui-state')

describe('ui-state: pinned sessions', () => {
  beforeEach(async () => {
    await rm(uiStateDir, { recursive: true, force: true })
  })
  afterAll(async () => {
    await rm(homeDir.value, { recursive: true, force: true })
  })

  it('getPinnedSessions returns empty when unset', async () => {
    expect(await getPinnedSessions('proj-a')).toEqual([])
  })

  it('setPinnedSessions preserves order across writes', async () => {
    await setPinnedSessions('proj-a', ['a', 'b', 'c'])
    expect(await getPinnedSessions('proj-a')).toEqual(['a', 'b', 'c'])

    await setPinnedSessions('proj-a', ['c', 'a', 'b'])
    expect(await getPinnedSessions('proj-a')).toEqual(['c', 'a', 'b'])
  })

  it('setPinnedSessions with empty array clears that project', async () => {
    await setPinnedSessions('proj-a', ['x', 'y'])
    expect(await getPinnedSessions('proj-a')).toEqual(['x', 'y'])

    await setPinnedSessions('proj-a', [])
    expect(await getPinnedSessions('proj-a')).toEqual([])
  })

  it('a renamed session keeps its place, once', async () => {
    await setPinnedSessions('proj-a', ['a', 'b', 'c'])
    expect(await renamePinnedSessions('proj-a', new Map([['b', 'x']]))).toBe(true)
    expect(await getPinnedSessions('proj-a')).toEqual(['a', 'x', 'c'])
    expect(await renamePinnedSessions('proj-a', new Map([['b', 'x']])), 'nothing to do').toBe(false)
    await renamePinnedSessions('proj-a', new Map([['a', 'x']]))
    expect(await getPinnedSessions('proj-a')).toEqual(['x', 'c'])
  })

  it('two projects are independent', async () => {
    await setPinnedSessions('proj-a', ['a1', 'a2'])
    await setPinnedSessions('proj-b', ['b1'])

    expect(await getPinnedSessions('proj-a')).toEqual(['a1', 'a2'])
    expect(await getPinnedSessions('proj-b')).toEqual(['b1'])

    await setPinnedSessions('proj-a', [])
    expect(await getPinnedSessions('proj-a')).toEqual([])
    expect(await getPinnedSessions('proj-b')).toEqual(['b1'])
  })
})

describe('ui-state: unread watermarks (monotonic-max)', () => {
  const WATERMARKS = join(uiStateDir, 'unread-watermarks.json')

  beforeEach(async () => {
    await rm(uiStateDir, { recursive: true, force: true })
  })
  afterAll(async () => {
    await rm(homeDir.value, { recursive: true, force: true })
  })

  it('getUnreadWatermarks defaults all four maps to {} when unset', async () => {
    expect(await getUnreadWatermarks()).toEqual({
      projectReadAt: {},
      sessionReadAt: {},
      taskReadAt: {},
      recentClearedAt: {},
    })
  })

  it('back-compat: an old file with only projectReadAt/sessionReadAt loads with the new maps defaulted', async () => {
    const { writeFile } = await import('fs/promises')
    await mkdir(uiStateDir, { recursive: true })
    await writeFile(WATERMARKS, JSON.stringify({ projectReadAt: { p: 5 }, sessionReadAt: { 'p::s': 7 } }), 'utf-8')
    expect(await getUnreadWatermarks()).toEqual({
      projectReadAt: { p: 5 },
      sessionReadAt: { 'p::s': 7 },
      taskReadAt: {},
      recentClearedAt: {},
    })
  })

  it('merge advances a watermark to max and never backwards', async () => {
    await mergeUnreadWatermarks({ projectReadAt: { p: 100 } })
    expect((await getUnreadWatermarks()).projectReadAt).toEqual({ p: 100 })

    await mergeUnreadWatermarks({ projectReadAt: { p: 200 } }) // higher → advances
    expect((await getUnreadWatermarks()).projectReadAt).toEqual({ p: 200 })

    await mergeUnreadWatermarks({ projectReadAt: { p: 150 } }) // lower → ignored
    expect((await getUnreadWatermarks()).projectReadAt).toEqual({ p: 200 })

    await mergeUnreadWatermarks({ projectReadAt: { p: 200 } }) // equal → no change
    expect((await getUnreadWatermarks()).projectReadAt).toEqual({ p: 200 })
  })

  it('merge rejects decreases independently for session/task/clear keys', async () => {
    await mergeUnreadWatermarks({
      sessionReadAt: { 'p::s': 100 },
      taskReadAt: { 'p::t': 100 },
      recentClearedAt: { p: 100 },
    })
    await mergeUnreadWatermarks({
      sessionReadAt: { 'p::s': 50 },
      taskReadAt: { 'p::t': 50 },
      recentClearedAt: { p: 50 },
    })
    const wm = await getUnreadWatermarks()
    expect(wm.sessionReadAt).toEqual({ 'p::s': 100 })
    expect(wm.taskReadAt).toEqual({ 'p::t': 100 })
    expect(wm.recentClearedAt).toEqual({ p: 100 })
  })

  it('merge drops non-finite incoming values', async () => {
    await mergeUnreadWatermarks({ projectReadAt: { p: 100 } })
    await mergeUnreadWatermarks({ projectReadAt: { p: Infinity, q: NaN } })
    const wm = await getUnreadWatermarks()
    expect(wm.projectReadAt).toEqual({ p: 100 }) // p unchanged, q dropped
  })

  it('merge of one map leaves the other maps untouched', async () => {
    await mergeUnreadWatermarks({ projectReadAt: { p: 10 }, sessionReadAt: { 'p::s': 20 } })
    await mergeUnreadWatermarks({ taskReadAt: { 'p::t': 30 } })
    expect(await getUnreadWatermarks()).toEqual({
      projectReadAt: { p: 10 },
      sessionReadAt: { 'p::s': 20 },
      taskReadAt: { 'p::t': 30 },
      recentClearedAt: {},
    })
  })

  it('merge returns the persisted (merged) watermarks', async () => {
    await mergeUnreadWatermarks({ projectReadAt: { p: 100 } })
    const merged = await mergeUnreadWatermarks({ projectReadAt: { p: 50, q: 5 } })
    expect(merged.projectReadAt).toEqual({ p: 100, q: 5 })
  })
})

describe('ui-state: corruption recovery', () => {
  beforeEach(async () => {
    await rm(uiStateDir, { recursive: true, force: true })
  })
  afterAll(async () => {
    await rm(homeDir.value, { recursive: true, force: true })
  })

  it('getPinnedSessions returns [] when project entry is not a string array', async () => {
    const { writeFile } = await import('fs/promises')
    await mkdir(uiStateDir, { recursive: true })
    await writeFile(
      join(uiStateDir, 'pinned-sessions.json'),
      JSON.stringify({ proj: 'abc' }),
      'utf-8',
    )
    expect(await getPinnedSessions('proj')).toEqual([])
  })

  it('a file that is no JSON is empty, and a write drops the entries that are not valid', async () => {
    const { writeFile } = await import('fs/promises')
    await mkdir(uiStateDir, { recursive: true })
    const file = join(uiStateDir, 'pinned-sessions.json')
    await writeFile(file, '{not valid')
    expect(await getPinnedSessions('proj')).toEqual([])
    await writeFile(file, JSON.stringify({ bad: [1], good: ['a'] }))
    await setPinnedSessions('proj', ['b'])
    expect(JSON.parse(await readFile(file, 'utf-8'))).toEqual({ good: ['a'], proj: ['b'] })
  })

  it('a write keeps the text of a damaged file beside it', async () => {
    const { readdir, writeFile } = await import('fs/promises')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await mkdir(uiStateDir, { recursive: true })
    await writeFile(join(uiStateDir, 'pinned-sessions.json'), '{"a": ["x", "y"]')
    await setPinnedSessions('proj', ['b'])
    await setPinnedSessions('proj', ['c'])
    const aside = (await readdir(uiStateDir)).filter((f) => f.includes('.damaged-'))
    expect(aside).toHaveLength(1)
    expect(await readFile(join(uiStateDir, aside[0]!), 'utf-8')).toBe('{"a": ["x", "y"]')
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('getPinnedSessions returns [] when root is not an object', async () => {
    const { writeFile } = await import('fs/promises')
    await mkdir(uiStateDir, { recursive: true })
    await writeFile(
      join(uiStateDir, 'pinned-sessions.json'),
      JSON.stringify(['a', 'b']),
      'utf-8',
    )
    expect(await getPinnedSessions('proj')).toEqual([])
  })

  it('getPinnedSessions returns [] when entry array contains non-strings', async () => {
    const { writeFile } = await import('fs/promises')
    await mkdir(uiStateDir, { recursive: true })
    await writeFile(
      join(uiStateDir, 'pinned-sessions.json'),
      JSON.stringify({ proj: ['a', 1, 'c'] }),
      'utf-8',
    )
    expect(await getPinnedSessions('proj')).toEqual([])
  })
})

describe('ui-state: dismissed ACT generations (locked add/remove)', () => {
  const FILE = join(uiStateDir, 'dismissed-act-generations.json')

  beforeEach(async () => {
    await rm(uiStateDir, { recursive: true, force: true })
  })
  afterAll(async () => {
    await rm(homeDir.value, { recursive: true, force: true })
  })

  it('defaults to an empty set when unset', async () => {
    expect(await getDismissedActGenerations()).toEqual(new Set())
  })

  it('add unions and dedups; persists as a sorted JSON array', async () => {
    await addDismissedActGeneration('g:b')
    await addDismissedActGeneration('g:a')
    await addDismissedActGeneration('g:b') // dedup
    expect(await getDismissedActGenerations()).toEqual(new Set(['g:a', 'g:b']))
    expect(JSON.parse(await readFile(FILE, 'utf-8'))).toEqual(['g:a', 'g:b']) // sorted on disk
  })

  it('remove subtracts only the given ids, leaving the rest', async () => {
    await addDismissedActGeneration('g:a')
    await addDismissedActGeneration('g:b')
    await addDismissedActGeneration('g:c')
    await removeDismissedActGenerations(['g:a', 'g:missing'])
    expect(await getDismissedActGenerations()).toEqual(new Set(['g:b', 'g:c']))
  })

  it('add then remove of a DIFFERENT id preserves the add (locked RMW commute)', async () => {
    // Models the prune/add race at the store layer: an add and a remove of a
    // disjoint dead id must commute — current \ {dead} keeps the added id.
    await addDismissedActGeneration('g:live')
    await removeDismissedActGenerations(['g:dead'])
    expect(await getDismissedActGenerations()).toEqual(new Set(['g:live']))
  })

  it('remove of an empty / fully-absent set does not write the file', async () => {
    const { stat } = await import('fs/promises')
    await removeDismissedActGenerations([])
    await removeDismissedActGenerations(['g:absent'])
    await expect(stat(FILE)).rejects.toThrow() // never created
  })

  it('tolerates a non-array file by treating it as empty', async () => {
    const { writeFile } = await import('fs/promises')
    await mkdir(uiStateDir, { recursive: true })
    await writeFile(FILE, JSON.stringify({ not: 'an array' }), 'utf-8')
    expect(await getDismissedActGenerations()).toEqual(new Set())
    await addDismissedActGeneration('g:a')
    expect(await getDismissedActGenerations()).toEqual(new Set(['g:a']))
  })
})

describe('ui-state: a read during a write', () => {
  it('sees the old or the new watermarks, never none', async () => {
    const sessionReadAt = Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`proj::session-${i}`, 1]))
    await mergeUnreadWatermarks({ sessionReadAt })
    let writing = true
    const write = (async () => {
      for (let ts = 2; ts < 40; ts++) await mergeUnreadWatermarks({ sessionReadAt: { 'proj::session-0': ts } })
      writing = false
    })()
    const sizes = new Set<number>()
    while (writing) sizes.add(Object.keys((await getUnreadWatermarks()).sessionReadAt).length)
    await write
    expect([...sizes]).toEqual([5_000])
  })
})

it('a file that cannot be read now is not replaced', async () => {
  const file = join(uiStateDir, 'pinned-sessions.json')
  await setPinnedSessions('one', ['a', 'b'])
  await chmod(file, 0o200)
  await expect(setPinnedSessions('two', ['c'])).rejects.toThrow('EACCES')
  await chmod(file, 0o600)
  expect(await getPinnedSessions('one')).toEqual(['a', 'b'])
})
