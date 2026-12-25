/** What yaco does itself. `rename` renames the session in the terminal too. */
export type OwnCommand = { kind: 'history' } | { kind: 'rename'; name: string }

const SESSION_NAME = /^[a-zA-Z0-9_-]+$/

/** Null: the agent gets the text, also a title that yaco cannot have as the name of a session. */
export function ownCommand(text: string): OwnCommand | null {
  const [, command, rest = ''] = /^\/(resume|rename)(?:\s+(.*))?$/.exec(text.trim()) ?? []
  if (command === 'resume') return rest === '' ? { kind: 'history' } : null
  const name = rest.trim().replace(/\s+/g, '-')
  return command === 'rename' && SESSION_NAME.test(name) ? { kind: 'rename', name } : null
}
