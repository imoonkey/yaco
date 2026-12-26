// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { AttentionItem } from '../useAttention'
import { useNotices } from '../useNotices'

afterEach(() => { document.body.innerHTML = '' })

it.each([
  ['a dialog', '<div role="dialog" aria-modal="true"></div>', false],
  ['the Undo of a delete, which is at the bottom too', '<li data-sonner-toast data-y-position="bottom"></li>', false],
  ['a toast at the top', '<li data-sonner-toast data-y-position="top"></li>', true],
])('with %s on the screen', (_what, html, taken) => {
  document.body.innerHTML = html
  const { result } = renderHook(() => useNotices(true))
  let answer: boolean | undefined
  act(() => { answer = result.current.takeNotices!([{ subject: {} } as AttentionItem]) })
  expect([answer, result.current.notices.length]).toEqual([taken, taken ? 1 : 0])
})

it('a new notice of a session takes the place of its old one, also when its task is known only now', () => {
  const { result } = renderHook(() => useNotices(true))
  const about = (subject: object) => ({ subject: { kind: 'session', project: 'p', sessionName: 'a', ...subject } }) as AttentionItem
  const [old, other, now] = [about({}), about({ project: 'q' }), about({ task: 'Fix the total' })]
  for (const item of [old, other, now]) act(() => { result.current.takeNotices!([item]) })
  expect(result.current.notices).toEqual([now, other])
})
