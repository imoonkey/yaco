import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const reads = vi.hoisted(() => ({ count: 0 }))
vi.mock('fs/promises', async (orig) => {
  const actual = await orig<typeof import('fs/promises')>()
  return { ...actual, readFile: (...args: Parameters<typeof actual.readFile>) => { reads.count += 1; return actual.readFile(...args) } }
})

const home = await mkdtemp(join(tmpdir(), 'yaco-events-log-'))
vi.stubEnv('YACO_HOME', home)
const { appendEvent, readEvents, EVENTS_MAX_BYTES } = await import('../eventsLog')
afterAll(() => rm(home, { recursive: true, force: true }))

const TS = '2026-01-01T00:00:00Z'
const logOf = (project: string) => join(home, 'projects', project, 'events.jsonl')
const ids = async (project: string) => (await readEvents(project)).map((e) => e.id)

describe('eventsLog', () => {
  it('reads an unchanged log from the disk one time', async () => {
    await appendEvent('same', { id: 'a', ts: TS, kind: 'session_idle' })
    await ids('same')
    const before = reads.count
    expect(await ids('same')).toEqual(['a'])
    expect(await ids('same')).toEqual(['a'])
    expect(reads.count).toBe(before)
  })

  it('sees each append, also one of another writer', async () => {
    await appendEvent('grow', { id: 'a', ts: TS, kind: 'session_idle' })
    expect(await ids('grow')).toEqual(['a'])
    await appendEvent('grow', { id: 'b', ts: TS, kind: 'session_idle' })
    expect(await ids('grow')).toEqual(['a', 'b'])
    await appendFile(logOf('grow'), JSON.stringify({ id: 'c', ts: '2026-01-01T00:00:00Z', kind: 'task_done', projectId: 'grow' }) + '\n')
    expect(await ids('grow')).toEqual(['a', 'b', 'c'])
  })

  it('appends an id one time', async () => {
    await Promise.all([1, 2, 3].map((n) => appendEvent('once', { id: 'a', ts: TS, kind: 'session_idle', payload: { n } })))
    expect((await readFile(logOf('once'), 'utf-8')).trim().split('\n')).toHaveLength(1)
  })

  it('has no events of a log that is gone, and none of a malformed line', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await appendEvent('gone', { id: 'a', ts: TS, kind: 'session_idle' })
    await appendFile(logOf('gone'), 'not json\n')
    expect(await ids('gone')).toEqual(['a'])
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
    await rm(logOf('gone'))
    expect(await ids('gone')).toEqual([])
  })

  it('keeps a new event behind a line that a crash cut', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await appendEvent('cut', { id: 'a', ts: TS, kind: 'session_idle' })
    await appendFile(logOf('cut'), '{"id":"b","ts":"20')
    await appendEvent('cut', { id: 'c', ts: TS, kind: 'session_idle' })
    expect(await ids('cut')).toEqual(['a', 'c'])
    warn.mockRestore()
  })

  it('keeps the newest events when the log passes its cap', async () => {
    const text = 'x'.repeat(EVENTS_MAX_BYTES / 4)
    for (const id of ['1', '2', '3', '4', '5']) await appendEvent('cap', { id, ts: TS, kind: 'session_idle', payload: { text } })
    const kept = await ids('cap')
    expect(kept.at(-1)).toBe('5')
    expect(kept).not.toContain('1')
  })
})
