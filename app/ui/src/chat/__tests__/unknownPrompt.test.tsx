// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSession } from '../../types'
import { PromptCard } from '../PromptCard'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('a permission of a kind that the page does not know leads to Terminal', async () => {
  const prompt = { id: 'p1', answerable: true, permission: { kind: 'teleport', target: 'moon' } }
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ prompt })))
  const session: AgentSession = {
    name: 'a-1', provider: 'codex', status: 'blocked', blockReason: 'permission', notice: 'Teleport: moon', statusEnteredAt: 't0', project: 'p', summary: '',
  }
  render(<PromptCard onSendAfter={null} session={session} onOpenAgent={() => {}} focused visible />)
  await screen.findByText(/Reload the page/)
  expect(screen.getByText('Teleport: moon')).toBeTruthy()
  expect(screen.getAllByRole('button').map(button => button.textContent!.trim())).toEqual(['Open Terminal'])
})
