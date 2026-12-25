import { expect, it } from 'vitest'
import type { AgentSession } from '../types'
import { agentLook } from './agentLook'

const session = (over: Partial<AgentSession>): AgentSession =>
  ({ name: 'w', provider: 'claude', status: 'idle', project: 'p', summary: '', notice: 'text', question: { text: 'which one?' }, ...over })

it.each([
  [{ status: 'processing' }, undefined, { kind: 'works', label: 'Working' }],
  [{ status: 'processing' }, 'needs-you', { kind: 'waits', label: 'Has a question', notice: 'which one?' }],
  [{ status: 'processing' }, 'ready', { kind: 'works', label: 'Replied', notice: 'text' }],
  [{ status: 'blocked', blockReason: 'permission' }, 'needs-you', { kind: 'waits', label: 'Needs approval', notice: 'text' }],
  [{ status: 'blocked', blockReason: 'permission' }, 'with-parent', { kind: 'works', label: 'Asked its parent' }],
  [{ idleReason: 'limit' }, undefined, { kind: 'stopped', label: 'Usage limit', notice: 'text' }],
  [{ status: 'crashed', exitCode: 1 }, undefined, { kind: 'crashed', label: 'Crashed (exit 1)', notice: 'text' }],
  [{}, 'ready', { kind: 'your-turn', label: 'Your turn', notice: 'text' }],
  [{}, undefined, { kind: 'quiet', label: 'Idle' }],
] as const)('%o with the wait %s', (over, wait, look) => {
  expect(agentLook(session(over), wait)).toEqual(look)
})
