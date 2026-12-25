import { expect, it } from 'vitest'
import type { MobilePane } from '../../hooks/workspaceTypes'
import { nextTrail } from '../paneTrail'

type Step = MobilePane | 'show-files'
const walk = (...steps: Step[]) => steps.reduce<MobilePane[]>(
  (trail, step) => (step === 'show-files' ? nextTrail(trail, 'files', 'tasks') : nextTrail(trail, step, null)), ['files'])
/** The panes that back shows, until it leaves the app. */
function back(trail: MobilePane[]): MobilePane[] {
  const shown: MobilePane[] = []
  while (trail.length > 1 && shown.length < 20) {
    trail = nextTrail(trail, trail.at(-2)!, null)
    shown.push(trail.at(-1)!)
  }
  return shown
}

it('each pane is there once without a link', () => {
  expect(walk('editor', 'tasks', 'editor')).toEqual(['files', 'editor'])
  expect(walk('terminal', 'files')).toEqual(['files'])
})

it.each<[Step[], MobilePane[]]>([
  [['tasks', 'show-files'], ['tasks', 'files']],
  [['tasks', 'show-files', 'editor'], ['files', 'tasks', 'files']],
  [['editor', 'tasks', 'show-files', 'editor'], ['files', 'tasks', 'editor', 'files']],
  [['terminal', 'editor', 'tasks', 'show-files', 'editor'], ['files', 'tasks', 'editor', 'terminal', 'files']],
  [['tasks', 'show-files', 'editor', 'files', 'editor'], ['files', 'tasks', 'files']],
])('after %j, back shows %j', (steps, shown) => {
  expect(back(walk(...steps))).toEqual(shown)
})

it('a new visit of the task and its files does not make it longer', () => {
  expect(walk('tasks', 'show-files', 'editor', 'tasks', 'show-files', 'tasks', 'show-files')).toEqual(['files', 'tasks', 'files'])
})
