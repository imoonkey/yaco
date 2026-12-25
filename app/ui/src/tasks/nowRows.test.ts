import { expect, it } from 'vitest'
import type { AgentLook, AgentLooks } from './agentLook'
import { nowRows } from './nowRows'
import { buildTaskGraphModel, type RawTaskEntry } from './taskGraphModel'

const entry = (over: Partial<RawTaskEntry>): RawTaskEntry => ({ title: 'T', parent: null, depends: [], state: 'ready', ...over })
const look = (group: AgentLook['group'], since = 0): AgentLook => ({ kind: group === 'Quiet' ? 'quiet' : 'works', label: group, group, since })
const LOOKS: AgentLooks = new Map([
  ['works', look('Working')], ['asks', look('Needs you', 20)], ['asked-first', look('Needs you', 10)], ['idle', look('Quiet')],
])
const shown = (tasks: Record<string, RawTaskEntry>, looks: AgentLooks = LOOKS) =>
  Object.fromEntries([...nowRows(buildTaskGraphModel(tasks).model, looks)]
    .filter(([, rows]) => rows.length > 0)
    .map(([group, rows]) => [group, rows.map(({ task, agent }) => (agent ? `${task.id}:${agent}` : task.id))]))

it('a task has a row for each agent that works or waits, the longest wait first', () => {
  expect(shown({
    a: entry({ state: 'running', agents: ['works', 'asks', 'idle', 'gone'] }),
    b: entry({ state: 'running', agents: ['asked-first'] }),
  })).toEqual({ 'Needs you': ['b:asked-first', 'a:asks'], Working: ['a:works'] })
})

it('a running task whose agents rest or have no session is one that nobody works on', () => {
  expect(shown({
    a: entry({ state: 'running', agents: ['gone', 'idle'] }),
    b: entry({ state: 'running' }),
    c: entry({ state: 'blocked', agents: ['idle'] }),
  })).toEqual({ 'Nobody works on it': ['a:idle', 'b'], Blocked: ['c:idle'] })
})

it('a group has a row for an agent that works or waits, and none for itself', () => {
  expect(shown({
    a: entry({ state: 'running', agents: ['asks', 'idle'] }), a1: entry({ parent: 'a', state: 'done' }),
    b: entry({ state: 'running', agents: ['idle'] }), b1: entry({ parent: 'b', state: 'done' }),
  })).toEqual({ 'Needs you': ['a:asks'] })
})

it('a task can start when it and the groups above it wait for nothing', () => {
  expect(shown({
    done: entry({ state: 'done', workset: 'archive' }),
    dropped: entry({ state: 'cancelled' }),
    open: entry({ depends: ['done', 'dropped'] }),
    waits: entry({ depends: ['open'] }),
    group: entry({ depends: ['open'] }),
    child: entry({ parent: 'group' }),
    later: entry({ workset: 'backlog' }),
  })).toEqual({ 'Can start now': ['open'] })
})

it('says nothing about the agents while the sessions are not known', () => {
  expect(shown({ a: entry({ state: 'running', agents: ['works'] }) }, null)).toEqual({ Working: ['a:works'] })
})
