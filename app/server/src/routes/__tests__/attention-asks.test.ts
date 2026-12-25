import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { closeAsk, readAsks, type Ask } from 'yaco-cli/core/agent'
import { YacoCommandError } from '../../lib/yaco-cli'
import { answerText, sendAnswer } from '../../lib/asks'
import { findAsk, openAndReviewGenerations, projectAttention, type LiveSession, type ProjectionInput } from '../../lib/attention-projection'

const home = mkdtempSync(join(tmpdir(), 'yaco-asks-route-'))
vi.stubEnv('YACO_HOME', home)

const AT = '2026-12-25T10:00:00.000Z'
const ask: Ask = {
  sessionId: 's1', id: 'merge-12', at: AT, question: 'Merge pull request 12?', otherwise: 'It stays open',
  options: [{ label: 'Merge now' }, { label: 'Delete it, final', final: true }],
}
const lead: LiveSession = { project: 'proj', name: 'lead', status: 'processing', sessionId: 's1', asks: [ask] }
const GENERATION = `session_ask:proj::lead:merge-12:${AT}`
const input = (sessions: LiveSession[]): ProjectionInput => ({
  events: [], sessions, tasks: [], pins: {}, watermarks: { projectReadAt: {}, sessionReadAt: {} }, nowMs: Date.parse(AT), dismissedActGen: new Set(),
})

vi.mock('../../lib/attention-runtime', () => ({
  currentAttentionSnapshot: async () => projectAttention(input([await live()])),
  readAttentionAsk: async (generation: string) => findAsk([await live()], generation),
  notifyAttentionWatermarkChange: () => {},
}))
const sendToSession = vi.hoisted(() => vi.fn())
vi.mock('../../lib/agent', () => ({ sendToSession }))
const live = async (): Promise<LiveSession> => ({ ...lead, asks: await readAsks('s1') })

const { attentionRoutes } = await import('../attention')
const post = (path: string, body: unknown) =>
  attentionRoutes.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

beforeEach(() => {
  mkdirSync(join(home, 'asks'), { recursive: true })
  writeFileSync(join(home, 'asks', 's1.merge-12.json'), JSON.stringify(ask))
})
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe('an open question of an agent', () => {
  it('is a row below a permission, counts, and makes no alert and no event', () => {
    const blocked: LiveSession = { project: 'proj', name: 'other', status: 'blocked', blockReason: 'permission', statusEnteredAt: '2026-12-25T11:00:00.000Z', spawnedBy: 'user:web' }
    const all = input([lead, blocked])
    const { needsYou, global, hidden } = projectAttention(all)
    expect(needsYou.map(({ type }) => type)).toEqual(['session_blocked', 'session_ask'])
    expect(needsYou[1]).toMatchObject({ generation: GENERATION, message: ask.question, interrupt: false, ask: { options: ask.options, otherwise: ask.otherwise, reply: '> Merge pull request 12?\nMy answer: ' } })
    expect(global.count).toBe(2)
    expect(hidden).toEqual([])
    expect(openAndReviewGenerations(all).map(({ type }) => type)).toEqual(['session_blocked'])
  })

  it('has no row when its session crashed', () => {
    expect(projectAttention(input([{ ...lead, status: 'crashed' }])).needsYou).toEqual([])
  })

  it('is gone after the user dismisses it', async () => {
    const res = await post('/dismiss', { project: 'proj', kind: 'session', key: 'lead', generation: GENERATION })
    expect(res.status).toBe(204)
    expect(await readAsks()).toEqual([])
  })

  it('takes no answer for another version, or for an option that is not there', async () => {
    expect((await post('/answer', { generation: `${GENERATION}x`, option: 0 })).status).toBe(409)
    expect((await post('/answer', { generation: GENERATION, option: 2 })).status).toBe(400)
    expect((await post('/answer', { generation: GENERATION, option: 'length' })).status).toBe(400)
    expect(await readAsks()).toHaveLength(1)
  })
})

describe('POST /answer', () => {
  const answer = async () => {
    const res = await post('/answer', { generation: GENERATION, option: 0 })
    return { status: res.status, error: res.status === 204 ? undefined : ((await res.json()) as { error: string }).error }
  }

  it('sends to the session of the question as its user, only when it is ready', async () => {
    sendToSession.mockResolvedValueOnce(undefined)
    expect((await answer()).status).toBe(204)
    expect(sendToSession).toHaveBeenCalledWith('lead', '> Merge pull request 12?\nMy answer: Merge now', { ifReady: true, conversation: 's1' })
    expect(await readAsks()).toEqual([])
    expect((await answer()).status).toBe(409)
  })

  it('leaves the question and gives the reason of a refusal', async () => {
    sendToSession.mockRejectedValueOnce(new YacoCommandError('agent send', { code: 'CONFLICT', message: 'unsent text', details: undefined }))
    expect(await answer()).toEqual({ status: 409, error: 'unsent text' })
    expect(await readAsks()).toHaveLength(1)
  })

  it('says that the session is gone', async () => {
    sendToSession.mockRejectedValueOnce(new YacoCommandError('agent send', { code: 'NOT_FOUND', message: 'x', details: undefined }))
    expect(await answer()).toEqual({ status: 409, error: 'the session ended or has another name' })
  })

  it('never says "not sent" when that is not known', async () => {
    sendToSession.mockRejectedValueOnce(new Error('agent send timed out'))
    const { status, error } = await answer()
    expect(status).toBe(500)
    expect(error).toContain('not certain')
  })
})

describe('POST /draft', () => {
  const draft = () => post('/draft', { generation: GENERATION })

  it('puts the start of an answer in the input box of the session, and the question stays open', async () => {
    sendToSession.mockResolvedValueOnce(undefined)
    expect((await draft()).status).toBe(204)
    expect(sendToSession).toHaveBeenLastCalledWith('lead', '> Merge pull request 12?\nMy answer: ', { draft: true, conversation: 's1' })
    expect(await readAsks()).toHaveLength(1)
  })

  it('gives the reason of a refusal, and refuses a question that is closed', async () => {
    sendToSession.mockRejectedValueOnce(new YacoCommandError('agent send', { code: 'CONFLICT', message: 'unsent text', details: undefined }))
    const res = await draft()
    expect([res.status, await res.json()]).toEqual([409, { error: 'unsent text' }])
    rmSync(join(home, 'asks', 's1.merge-12.json'))
    expect((await draft()).status).toBe(409)
  })
})

describe('sendAnswer', () => {
  it('sends the exact question and label once, and closes it only then', async () => {
    let done = () => {}
    const send = vi.fn(() => new Promise<void>((resolve) => { done = resolve }))
    const first = sendAnswer(ask, 1, send)
    expect(await sendAnswer(ask, 0, send)).toBe(false)
    await vi.waitFor(() => expect(send).toHaveBeenCalled())
    expect(await readAsks()).toHaveLength(1)
    done()
    expect(await first).toBe(true)
    expect(send.mock.calls).toEqual([['> Merge pull request 12?\nMy answer: Delete it, final']])
    expect(answerText(ask, 1)).toContain(ask.options[1]!.label)
    expect(await readAsks()).toEqual([])
    expect(await sendAnswer(ask, 0, send)).toBe(false) // A second device that read it before.
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('closes the question also when the answer itself moves the conversation to another id', async () => {
    const send = vi.fn(async () => {
      writeFileSync(join(home, 'asks', 's2.merge-12.json'), JSON.stringify({ ...ask, sessionId: 's2' }))
      writeFileSync(join(home, 'asks', 's3.merge-12.json'), JSON.stringify({ ...ask, sessionId: 's3', at: '2026-12-25T11:00:00.000Z' }))
      rmSync(join(home, 'asks', 's1.merge-12.json'))
    })
    expect(await sendAnswer(ask, 0, send)).toBe(true)
    expect((await readAsks()).map(({ sessionId }) => sessionId)).toEqual(['s3'])
    rmSync(join(home, 'asks', 's3.merge-12.json'))
  })

  it('takes no second tap on the moved question while the first answer is on its way', async () => {
    let done = () => {}
    const moved = { ...ask, sessionId: 's2' }
    const send = vi.fn(() => new Promise<void>((resolve) => { done = resolve }))
    const first = sendAnswer(ask, 0, send)
    await vi.waitFor(() => expect(send).toHaveBeenCalled())
    writeFileSync(join(home, 'asks', 's2.merge-12.json'), JSON.stringify(moved))
    rmSync(join(home, 'asks', 's1.merge-12.json'))
    const second = vi.fn(async () => {})
    expect(await sendAnswer(moved, 1, second)).toBe(false)
    expect(second).not.toHaveBeenCalled()
    done()
    expect(await first).toBe(true)
    expect(await readAsks()).toEqual([])
  })

  it('keeps the question when the send is refused', async () => {
    await expect(sendAnswer(ask, 0, async () => { throw new Error('unsent text') })).rejects.toThrow('unsent text')
    expect(await closeAsk('s1', 'merge-12', AT)).toBe(true)
  })
})
