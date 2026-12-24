import { expect, it } from 'vitest'
import { validateSessionName } from '../session-names'

it('takes the names of sessions', () => {
  for (const name of ['shell-1', 'my-app_claude.2', '_a']) expect(() => validateSessionName(name)).not.toThrow()
})

it('refuses a name that a command reads as an option', () => {
  for (const name of ['--all', '-t', '', 'a b', 'a/b']) expect(() => validateSessionName(name)).toThrow(/Invalid session name/)
})
