import { expect, it } from 'vitest'
import { peerFor } from '../useChatPeers'
import type { AgentSession } from '../../types'

const row = (createdAt?: string) => ({ name: 'w', createdAt }) as AgentSession
it('is the session that had the name when the message came, and no later one', () => {
  expect(peerFor([row('2026-12-25T10:00:00Z')], 'w', '2026-12-25T11:00:00Z')).toBeTruthy()
  expect(peerFor([row('2026-12-25T10:00:00Z')], 'w', '2026-12-25T09:00:00Z')).toBeUndefined()
  expect(peerFor([row('2026-12-25T10:00:00Z')], 'other', '2026-12-25T11:00:00Z')).toBeUndefined()
  expect(peerFor([row()], 'w', '2026-12-25T11:00:00Z')).toBeUndefined()
  expect(peerFor([row('2026-12-25T10:00:00Z')], 'w', null)).toBeUndefined()
})
