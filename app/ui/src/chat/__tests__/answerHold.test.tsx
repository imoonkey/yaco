// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAnswerHold } from '../useAnswerHold'

const VIEW = 600
type Answer = { key: string; top: number; height: number }
let answer: Answer | null = { key: '1:0', top: 100, height: 40 }
const hold = vi.fn()
function List({ end = 0, follows = true, turnOpen = true, cameAway = [], seen }: { end?: number; follows?: boolean; turnOpen?: boolean; cameAway?: string[]; seen?: string }) {
  const scroller = useRef<HTMLDivElement>(null)
  useAnswerHold(scroller, useRef<number | null>(null), end, turnOpen, new Set(cameAway), seen, follows ? hold : null)
  return <div ref={scroller}>{answer && <div data-copyable data-block={answer.key === 'live' ? undefined : answer.key} />}</div>
}
const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
  return (this.matches('[data-copyable]') ? { top: answer!.top, height: answer!.height } : { top: 0, height: VIEW }) as DOMRect
})
vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(VIEW)
afterEach(() => { cleanup(); hold.mockReset(); expect(rect).toHaveBeenCalled() })

function show(...steps: Answer[]) {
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
it('with no turn at work, stops only at an answer that came while the user was away', () => {
  answer = { key: '1:0', top: 200, height: 40 }
  const { rerender } = render(<List turnOpen={false} />)
  const next = (key: string, top: number, height: number, cameAway: string[]) => {
    answer = { key, top, height }
    rerender(<List turnOpen={false} cameAway={cameAway} />)
  }
  next('2:0', -700, 1300, [])
  next('2:0', -700, 1300, ['2:0'])
  next('3:0', 100, 460, ['2:0', '3:0'])
  next('3:0', -20, 620, ['2:0', '3:0']) // Larger letters.
  expect(hold).not.toHaveBeenCalled()
  next('4:0', -700, 1300, ['4:0'])
  expect(hold).toHaveBeenCalledTimes(1)
})
it.each([true, false])('does not stop at an answer that the user saw as live text (turn at work: %s)', (turnOpen) => {
  answer = { key: '1:0', top: 200, height: 40 }
  const { rerender } = render(<List turnOpen={turnOpen} />)
  answer = { key: '2:0', top: -700, height: 1300 }
  rerender(<List turnOpen={turnOpen} cameAway={['2:0']} seen="2:0" />)
  expect(hold).not.toHaveBeenCalled()
})
it.each([['100:0', 0], ['300:0', 1], ['live', 1]])('after a page without an answer, stops at one that is new and not at one of an older page (%s)', (key, times) => {
  answer = null
  const { rerender } = render(<List end={200} />)
  answer = { key, top: 300, height: 92 } // Before its text is laid out.
  rerender(<List end={400} />)
  answer = { key, top: -700, height: 1300 }
  rerender(<List end={400} />)
  expect(hold).toHaveBeenCalledTimes(times)
})
