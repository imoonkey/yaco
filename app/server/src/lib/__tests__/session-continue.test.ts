/** The pages that the first prompt comes from, when the session changes its log file
 *  between two of them. */
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSessionState } from '../agent'

const readChatPage = vi.hoisted(() => vi.fn())
vi.mock('yaco-cli/core/agent/transcript', () => ({ readChatPage }))

import { buildContinuePrompt, TranscriptChanged } from '../session-continue'

const dir = mkdtempSync(join(tmpdir(), 'yaco-continue-pages-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
beforeEach(() => { readChatPage.mockReset() })

const state = { handle: 'old', provider: 'codex', sessionPath: '/repo', status: 'idle' } as AgentSessionState
function page(logId: string, kind: 'user' | 'assistant' | 'agent', start: number, end: number) {
  const log = join(dir, `${logId}.jsonl`)
  writeFileSync(log, '')
  readChatPage.mockImplementationOnce(async (_state, _cursor, onLog) => {
    await onLog(log)
    return { ok: true, value: { logId, start, end, context: { place: { path: `/${logId}` } }, items: [{ key: `${start}`, kind, text: `${kind} of ${logId}`, ...(kind === 'agent' && { from: 'boss' }) }] } }
  })
}

it('begins again when the log changes, and quotes only the new one', async () => {
  page('one', 'assistant', 500, 900)
  page('two', 'user', 100, 500)
  page('two', 'assistant', 300, 600)
  page('two', 'user', 0, 300)
  const prompt = await buildContinuePrompt(state)
  expect(prompt).toContain(`${join(dir, 'two.jsonl')} `)
  expect(prompt).toContain('last in: /two')
  expect(prompt).toContain('> user of two')
  expect(prompt).toContain('> assistant of two')
  expect(prompt).not.toContain('of one')
})

it('begins again when the page does not end where the last one started', async () => {
  page('one', 'assistant', 500, 900)
  page('one', 'user', 0, 200)
  page('one', 'assistant', 0, 200)
  await buildContinuePrompt(state)
  expect(readChatPage).toHaveBeenCalledTimes(3)
})

it('gives up when the log changes again', async () => {
  for (const id of ['one', 'two', 'three', 'four']) page(id, 'assistant', 500, 900)
  await expect(buildContinuePrompt(state)).rejects.toThrow(TranscriptChanged)
})

it('quotes the last prompt of the user and a newer message of another agent', async () => {
  page('one', 'agent', 600, 900)
  page('one', 'assistant', 300, 600)
  page('one', 'user', 0, 300)
  const prompt = await buildContinuePrompt(state)
  expect(prompt).toContain('Last user prompt (it can be cut):\n> user of one')
  expect(prompt).toContain('Last message of the agent "boss" (it can be cut):\n> agent of one')
})

it('quotes no message of an agent that is older than the last prompt of the user', async () => {
  page('one', 'user', 600, 900)
  page('one', 'agent', 300, 600)
  page('one', 'assistant', 0, 300)
  expect(await buildContinuePrompt(state)).not.toContain('agent of one')
})
