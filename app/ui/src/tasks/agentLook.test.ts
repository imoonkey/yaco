import { expect, it } from 'vitest'
import type { AgentSession } from '../types'
import { agentLook } from './agentLook'

const since = 1_000
const session = (over: Partial<AgentSession>): AgentSession => ({
  name: 'w', provider: 'claude', status: 'idle', project: 'p', summary: '',
  notice: 'text', question: { text: 'which one?' }, statusEnteredAt: new Date(since).toISOString(), ...over,
})

it.each([
  [{ status: 'processing' }, undefined, { kind: 'works', label: 'Working', group: 'Working' }],
  [{ status: 'processing' }, 'needs-you', { kind: 'waits', label: 'Has a question', notice: 'which one?', group: 'Needs you' }],
  [{ status: 'processing' }, 'ready', { kind: 'works', label: 'Replied', notice: 'text', group: 'Your turn' }],
  [{ status: 'blocked', blockReason: 'permission' }, 'needs-you', { kind: 'waits', label: 'Needs approval', notice: 'text', group: 'Needs you' }],
  [{ status: 'blocked', blockReason: 'permission' }, 'with-parent', { kind: 'works', label: 'Asked its parent', group: 'Working' }],
  [{ idleReason: 'limit' }, undefined, { kind: 'stopped', label: 'Usage limit', notice: 'text', group: 'Needs you' }],
  [{ status: 'crashed', exitCode: 1 }, undefined, { kind: 'crashed', label: 'Crashed (exit 1)', notice: 'text', group: 'Needs you' }],
  [{}, 'ready', { kind: 'your-turn', label: 'Your turn', notice: 'text', group: 'Your turn' }],
  [{}, undefined, { kind: 'quiet', label: 'Idle', group: 'Quiet' }],
] as const)('%o with the wait %s', (over, kind, look) => {
  expect(agentLook(session(over), kind && { kind, since: 5 })).toEqual({ ...look, since: kind ? 5 : since })
})
