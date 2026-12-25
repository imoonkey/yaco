// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import { defaultFileState, type FileState } from '../../hooks/workspaceTypes'
import type { WorktreeInfo } from '../../hooks/useProjectWorktrees'

const offerCopy = vi.hoisted(() => vi.fn())
const dismiss = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { dismiss } }))
vi.mock('../../lib/offerCopy', () => ({ offerCopy }))

import { useGoneDrafts } from '../useGoneDrafts'

const list = (...ids: string[]) => ids.map(id => ({ id }) as WorktreeInfo)
const draft = (text: string | null): FileState => ({ ...defaultFileState(), draft: text })
const forget = vi.fn()
const props = {
  projectPath: '/p', forget, isListCurrent: true, worktrees: list('/p', '/p/wt/docs'),
  filesByWorktree: { '/p': { 'a.md': draft('main') }, '/p/wt/docs': { 'a.md': draft('mine'), 'b.md': draft(null) } },
}

beforeEach(() => { vi.clearAllMocks() })
afterEach(cleanup)

it('offers each draft of a removed worktree one time, and forgets it when the user took it', () => {
  const { rerender } = renderHook(useGoneDrafts, { initialProps: props })
  rerender({ ...props, worktrees: list('/p'), isListCurrent: false })
  rerender({ ...props, worktrees: [] })
  expect(offerCopy).not.toHaveBeenCalled()

  rerender({ ...props, worktrees: list('/p') })
  rerender({ ...props, worktrees: list('/p') })
  expect(offerCopy).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/docs.*a\.md/), 'mine', expect.any(String), expect.any(Function))
  expect(forget).not.toHaveBeenCalled()
  offerCopy.mock.calls[0][3]()
  expect(forget).toHaveBeenCalledExactlyOnceWith('a.md', '/p/wt/docs', 'mine')
})

it('ends the offer without the draft when the worktree is back, and offers a later removal again', () => {
  const { rerender } = renderHook(useGoneDrafts, { initialProps: { ...props, worktrees: list('/p') } })
  rerender({ ...props })
  expect(dismiss).toHaveBeenCalledExactlyOnceWith(offerCopy.mock.calls[0][2])
  offerCopy.mock.calls[0][3]()
  expect(forget).not.toHaveBeenCalled()
  rerender({ ...props, worktrees: list('/p') })
  expect(offerCopy).toHaveBeenCalledTimes(2)
})
