// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAnswerHold } from '../useAnswerHold'

const VIEW = 600
let answer = { key: '1:0', top: 100, height: 40 }
const hold = vi.fn()
function List({ follows = true, isUnread = true }: { follows?: boolean; isUnread?: boolean }) {
  const scroller = useRef<HTMLDivElement>(null)
  useAnswerHold(scroller, useRef<number | null>(null), isUnread, follows ? hold : null)
  return <div ref={scroller}><div data-copyable data-block={answer.key === 'live' ? undefined : answer.key} /></div>
}
const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
  return (this.matches('[data-copyable]') ? { top: answer.top, height: answer.height } : { top: 0, height: VIEW }) as DOMRect
})
vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(VIEW)
afterEach(() => { cleanup(); hold.mockReset(); expect(rect).toHaveBeenCalled() })

function show(...steps: (typeof answer)[]) {
  answer = steps[0]!
  const { rerender } = render(<List />)
  for (const step of steps.slice(1)) {
    answer = step
    rerender(<List />)
  }
}

it('stops when the start of a long answer gets out of the view, or when one comes at one time', () => {
  show({ key: 'live', top: 200, height: 380 }, { key: 'live', top: -20, height: 600 })
  expect(hold).toHaveBeenCalledTimes(1)
  show({ key: '1:0', top: 200, height: 40 }, { key: '2:0', top: -700, height: 1300 })
  expect(hold).toHaveBeenCalledTimes(2)
})
it('does not stop at a short text that other rows push out of the view', () => {
  show({ key: '1:0', top: 200, height: 40 }, { key: '1:0', top: -20, height: 40 })
  expect(hold).not.toHaveBeenCalled()
})
it('does not stop at a long answer that has ended when rows below it push it out of the view', () => {
  show({ key: '1:0', top: 60, height: 460 }, { key: '1:0', top: -20, height: 460 })
  expect(hold).not.toHaveBeenCalled()
})
it('does not stop at an answer that was there, nor again when the log takes over the live text', () => {
  show({ key: '1:0', top: -700, height: 1300 }, { key: '1:0', top: -720, height: 1300 })
  show({ key: 'live', top: -700, height: 1300 }, { key: '3:0', top: -700, height: 1300 })
  expect(hold).not.toHaveBeenCalled()
})
it('stops at an answer that came while the user was away, but not at one that is only drawn again', () => {
  answer = { key: '1:0', top: 200, height: 40 }
  const { rerender } = render(<List isUnread={false} />)
  answer = { key: '2:0', top: -700, height: 1300 }
  rerender(<List isUnread={false} />)
  rerender(<List />)
  expect(hold).not.toHaveBeenCalled()
  answer = { key: '3:0', top: -700, height: 1300 }
  rerender(<List />)
  expect(hold).toHaveBeenCalledTimes(1)
})
