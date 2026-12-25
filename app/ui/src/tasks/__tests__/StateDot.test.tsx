// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { TaskState } from '../taskGraphModel'
import { StateDot } from '../shared/StateDot'

const marks = (state: string) => [...renderToStaticMarkup(<StateDot state={state as TaskState} />).matchAll(/<(circle|path|line) (.*?)>/g)].map(([, tag]) => tag)

it.each([
  ['ready', ['circle']],
  ['running', ['circle', 'path']],
  ['done', ['circle']],
  ['blocked', ['circle', 'line']],
  ['cancelled', ['circle', 'line']],
  ['a state of a later version', []],
])('%s has its own mark', (state, expected) => {
  expect(marks(state)).toEqual(expected)
})

it('a blocked task has a slanted line, a cancelled one a flat line', () => {
  const y = (state: TaskState) => /y1="(.*?)".* y2="(.*?)"/.exec(renderToStaticMarkup(<StateDot state={state} />))!.slice(1)
  expect(y('blocked')).toEqual(['2', '6'])
  expect(y('cancelled')).toEqual(['4', '4'])
})
