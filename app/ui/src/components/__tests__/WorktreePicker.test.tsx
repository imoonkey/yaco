// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorktreeInfo } from '../../hooks/useProjectWorktrees'
import type { AgentSession } from '../../types'
import { WorktreePicker } from '../WorktreePicker'

afterEach(cleanup)

const wt = (over: Partial<WorktreeInfo>): WorktreeInfo => ({
  id: '/r/.yaco/worktrees/a', name: 'a', branch: 'task/a', head: 'abc', isPrimary: false,
  dirty: false, ahead: 0, behind: 3, ...over,
})
const at = (name: string, sessionPath: string) => ({ name, sessionPath }) as AgentSession

/** The row of one worktree, in the open list. */
function row(info: WorktreeInfo, sessions: AgentSession[] | null) {
  render(
    <WorktreePicker
      worktrees={[info]} activeWorktree={null} sessions={sessions}
      onSelect={() => {}} open onOpenChange={() => {}} onStart={() => {}}
    />,
  )
  return within(screen.getByRole('option'))
}

describe('WorktreePicker — merged and sessions', () => {
  it('shows "merged" when main has all commits of the branch and more', () => {
    expect(row(wt({}), []).getByText('merged')).toBeTruthy()
  })

  it.each([
    ['the branch has commits that main does not have', wt({ ahead: 1 })],
    ['the branch is even with main', wt({ behind: 0 })],
    ['it is the primary checkout', wt({ isPrimary: true })],
  ])('does not show "merged" when %s', (_why, info) => {
    expect(row(info, []).queryByText('merged')).toBeNull()
  })

  it('does not show "merged" before the sessions are known', () => {
    expect(row(wt({}), null).queryByText('merged')).toBeNull()
  })

  it('counts the sessions in the worktree, and then does not show "merged"', () => {
    const r = row(wt({}), [
      at('w-one', '/r/.yaco/worktrees/a'), at('w-two', '/r/.yaco/worktrees/a/app'),
      at('other', '/r/.yaco/worktrees/a-b'), at('root', '/r'),
    ])
    expect(r.getByTitle('Sessions: w-one, w-two').textContent).toBe('2')
    expect(r.queryByText('merged')).toBeNull()
  })

  it('shows no count on the primary checkout, which contains all worktrees', () => {
    expect(row(wt({ id: '/r', isPrimary: true }), [at('w', '/r/x')]).queryByTitle(/Sessions/)).toBeNull()
  })
})

it('starts an agent in the selected worktree', () => {
  const onStart = vi.fn()
  render(<WorktreePicker worktrees={[wt({})]} activeWorktree="/r/.yaco/worktrees/a" sessions={[]} onSelect={() => {}} open={false} onOpenChange={() => {}} onStart={onStart} />)
  fireEvent.click(screen.getByRole('button', { name: 'New Codex in this worktree' }))
  expect(onStart).toHaveBeenCalledWith('codex')
})
