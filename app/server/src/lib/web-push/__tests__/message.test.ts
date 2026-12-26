import { describe, expect, it } from 'vitest'
import { messageFor, type PushItem } from '../send'

const item = (over: Partial<PushItem> = {}): PushItem => ({
  generation: 'session_idle:proj::worker:t1', type: 'session_idle', tier: 'handoff', group: 'ready',
  subject: { kind: 'session', project: 'proj', sessionName: 'worker' },
  title: 'Your turn', message: '## Result **All** green', answer: 'Result All green', tsMs: 1, count: 1, interrupt: true, ...over,
})
const blocked = (title: string, message: string) => messageFor(item({ type: 'session_blocked', title, message, answer: undefined }))

describe('messageFor', () => {
  it('names the session and the project, the session first', () => {
    expect(messageFor(item()).title).toBe('worker · proj')
    const long = { kind: 'session' as const, project: 'p'.repeat(80), sessionName: 's'.repeat(80) }
    expect(messageFor(item({ subject: long }))).toMatchObject({ title: `${'s'.repeat(80)} · ${'p'.repeat(80)}`, project: long.project, session: long.sessionName })
  })

  it('names the task of a session with a made name, and still opens the session', () => {
    const subject = { kind: 'session' as const, project: 'proj', sessionName: 'worker', task: 'Fix the total' }
    expect(messageFor(item({ subject }))).toMatchObject({ title: 'Fix the total · proj', session: 'worker' })
  })

  it.each([['修', 19], ['a', 39]])('cuts a long task by its width, so that a phone still shows the project (%s)', (char, count) => {
    const subject = { kind: 'session' as const, project: 'proj', sessionName: 'worker', task: char.repeat(100) }
    expect(messageFor(item({ subject })).title).toBe(`${char.repeat(count)}… · proj`)
  })

  it('a usage limit names how many sessions stopped, and opens none of them', () => {
    const sessions = [{ project: 'proj', name: 'a' }, { project: 'other', name: 'b' }]
    expect(messageFor(item({
      type: 'session_limit', subject: { kind: 'sessions', project: 'proj', sessions }, title: 'Usage limit', message: 'resets 4pm', answer: undefined,
    }))).toMatchObject({ title: '2 sessions stopped', body: 'Usage limit: resets 4pm', project: 'proj', session: '' })
  })

  it.each(['Your turn', 'Replied'])('"%s" shows only the answer', (title) => {
    expect(messageFor(item({ title })).body).toBe('Result All green')
  })

  it.each(['Your turn', 'Replied'])('"%s" without an answer says "Your turn"', (title) => {
    expect(messageFor(item({ title, message: '', answer: '' })).body).toBe('Your turn')
  })

  it.each([
    ['Needs approval', 'Bash: rm **/*.tmp', 'Needs approval: Bash: rm **/*.tmp'],
    ['Has a question', 'Which one?', 'Has a question: Which one?'],
    ['Needs trust review', '', 'Needs trust review'],
  ])('"%s" comes before its text', (title, message, body) => expect(blocked(title, message).body).toBe(body))

  it('"Agents finished" comes before the answer', () => {
    expect(messageFor(item({ title: 'Agents finished' })).body).toBe('Agents finished: Result All green')
  })

  it('cuts the body at 120 whole characters, the state included', () => {
    for (const char of ['修', '🎉']) {
      const { body } = blocked('Has a question', char.repeat(200))
      expect([...body]).toHaveLength(120)
      expect(body).toMatch(new RegExp(`^Has a question: ${char}+…$`, 'u'))
    }
  })
})
