import { describe, expect, it } from 'vitest'
import { fitStatusBar } from '../statusBarFit'
import type { SessionContext } from '../transcript'

const context: SessionContext = {
  model: 'Opus 5.6', effort: 'medium', tokens: { used: 290_000, window: 1_000_000, left: 71 },
  mode: { text: 'bypass permissions on', tone: 'bypass' }, place: { path: '/work/chat-ux', branch: 'task/chat-ux' }, background: { shell: 1 },
}
const line = (...texts: string[]) => texts.filter(Boolean).join('  ')
const rows = (extra: Partial<SessionContext>, columns: number) => {
  const { folder, branch, model, context: usage, mode, background } = fitStatusBar({ ...context, ...extra }, columns, true)
  return [line(`${folder} ${branch}`.trim(), usage), line(model, mode, background)]
}

describe('two rows', () => {
  it('has the place and the context above the model, the mode and the background work', () => {
    expect(rows({}, 49)).toEqual(['chat-ux (task/chat-ux)  71% left (1M)', 'Opus 5.6 medium  bypass permissions on  1 shell'])
  })
  it('cuts the branch at its start, then drops it, then cuts the folder', () => {
    expect(rows({}, 37)[0]).toBe('chat-ux (task/chat-ux)  71% left (1M)')
    expect(rows({}, 36)[0]).toBe('chat-ux (…sk/chat-ux)  71% left (1M)')
    expect(rows({}, 32)[0]).toBe('chat-ux (…hat-ux)  71% left (1M)')
    expect(rows({}, 31)[0]).toBe('chat-ux  71% left (1M)')
    expect(rows({}, 20)[0]).toBe('chat…  71% left (1M)')
    expect(rows({ place: { path: '/work/chat-ux', branch: 'main' } }, 29)[0]).toBe('chat-ux (main)  71% left (1M)')
  })
  it('cuts no character in two', () => {
    const { branch } = fitStatusBar({ ...context, place: { path: '/work/chat-ux', branch: 'task/abc🚀12345' } }, 32, true)
    expect(branch).toBe('(…🚀12345)')
  })
  it('cuts the effort first, then the kinds of the background work, and no count in its middle', () => {
    const background = { shell: 2, monitor: 1, agent: 2 }
    expect(rows({ background }, 69)[1]).toBe('Opus 5.6 medium  bypass permissions on  2 shells, 1 monitor, 2 agents')
    expect(rows({ background }, 68)[1]).toBe('Opus 5.6  bypass permissions on  2 shells, 1 monitor, 2 agents')
    expect(rows({ background }, 61)[1]).toBe('Opus 5.6  bypass permissions on  5 background tasks')
    expect(rows({ background }, 50)[1]).toBe('Opus 5.6  bypass permissions on  5 tasks')
    expect(rows({ background: { shell: 1 } }, 46)[1]).toBe('Opus 5.6  bypass permissions on  1 shell')
  })
  it('no row is longer than its room, from a phone on', () => {
    const long = { place: { path: '/work/a-folder-with-a-long-name', branch: 'task/a-branch-with-a-very-long-name' }, background: { shell: 12, monitor: 3, agent: 10 } }
    for (let columns = 41; columns < 120; columns++) {
      for (const row of rows(long, columns)) expect(row.length).toBeLessThanOrEqual(columns)
    }
  })
})

describe('one row', () => {
  it('cuts only the place', () => {
    const fit = (columns: number) => fitStatusBar({ ...context, background: { shell: 2, agent: 1 } }, columns, false)
    expect(fit(97)).toEqual({
      folder: 'chat-ux', branch: '(task/chat-ux)', model: 'Opus 5.6 medium', context: '71% left (1M)', mode: 'bypass permissions on', background: '2 shells, 1 agent',
    })
    expect(fit(92)).toMatchObject({ folder: 'chat-ux', branch: '(…chat-ux)' })
    expect(fit(82)).toMatchObject({ folder: 'chat-ux', branch: '', model: 'Opus 5.6 medium', background: '2 shells, 1 agent' })
  })
})
