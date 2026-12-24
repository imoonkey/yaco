// The pickers of the composer as data: what the word at the caret asks for, what fits
// it, and the text that a choice puts in its place. Pure, and it knows no provider: the
// tokens come from the server.
// -> See: doc/main/app/ui/chat-view.md
import { Fzf, byLengthAsc } from 'fzf'
import { fuzzySearch, type SearchEntry } from '../lib/fuzzySearch'

export interface NamedEntry {
  name: string
  description: string
}

/** What a message to the agent of a session can name. */
export interface ComposerCatalog {
  skillPrefix: '/' | '$'
  filePrefix: '@' | ''
  commands: NamedEntry[]
  skills: NamedEntry[]
}

/** What is typed of a name, from `start` to the caret at `end`. */
export interface Trigger {
  lists: 'files' | 'skills' | 'commands and skills'
  query: string
  start: number
  end: number
}

export interface PickerItem {
  kind: 'file' | 'folder' | 'skill' | 'command'
  label: string
  detail: string
  /** What goes into the draft. */
  token: string
}

const MAX_ITEMS = 100

const SHELL_VARIABLES = new Set(['PATH', 'HOME', 'USER', 'SHELL', 'PWD', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'TERM'])

/** `$5`, `$(pwd)`, `$?`, `$_` and `$HOME` are shell, as they are for Codex. */
const isShellForm = (query: string): boolean =>
  query !== '' && (!/^[a-z]/i.test(query) || SHELL_VARIABLES.has(query))

export function findTrigger(text: string, caret: number, skillPrefix: ComposerCatalog['skillPrefix']): Trigger | null {
  const before = text.slice(0, caret)
  const word = /\S*$/.exec(before)![0]
  const rest = /^\S*/.exec(text.slice(caret))![0]
  const query = word.slice(1)
  // Right behind the sign of a word there is no telling if the word belongs to it.
  if (query === '' && rest !== '') return null
  const start = caret - word.length
  // The text behind the caret stays: a language without spaces has no end of a word there.
  const at = { query, start, end: caret }

  if (word[0] === '@') return { lists: 'files', ...at }
  if (word[0] === '/' && start === 0) return { lists: 'commands and skills', ...at }
  if (word[0] === '/' && !query.includes('/')) return { lists: 'skills', ...at }
  if (word[0] === '$' && skillPrefix === '$' && !isShellForm(query + rest)) return { lists: 'skills', ...at }
  return null
}

/** A folder ends in `/`, and the entries near the top come first. */
export function toFileIndex(entries: SearchEntry[]): SearchEntry[] {
  const depth = (entry: SearchEntry) => entry.path.split('/').length
  return entries
    .map(entry => ({ entry, depth: depth(entry) }))
    .sort((a, b) => a.depth - b.depth || (a.entry.path < b.entry.path ? -1 : 1))
    .map(({ entry }) => (entry.type === 'dir' ? { ...entry, name: `${entry.name}/`, path: `${entry.path}/` } : entry))
}

function fileToken(path: string, prefix: string): string {
  return prefix + (/\s/.test(path) && !path.includes('"') ? `"${path}"` : path)
}

export function pickerItems(trigger: Trigger, catalog: ComposerCatalog, files: SearchEntry[]): PickerItem[] {
  if (trigger.lists === 'files') {
    return fuzzySearch(files, trigger.query, []).map(({ entry }) => ({
      kind: entry.type === 'dir' ? 'folder' : 'file',
      label: entry.name,
      detail: entry.path,
      token: fileToken(entry.path, catalog.filePrefix),
    }))
  }
  const toItem = (kind: 'command' | 'skill', prefix: string) => ({ name, description }: NamedEntry): PickerItem =>
    ({ kind, label: name, detail: description, token: prefix + name })
  const items = [
    ...(trigger.lists === 'skills' ? [] : catalog.commands.map(toItem('command', '/'))),
    ...catalog.skills.map(toItem('skill', catalog.skillPrefix)),
  ]
  if (trigger.query === '') return items.slice(0, MAX_ITEMS)
  return new Fzf(items, { selector: item => item.label, tiebreakers: [byLengthAsc], limit: MAX_ITEMS })
    .find(trigger.query).map(result => result.item)
}

/** The draft with what was typed replaced by the token and one space. The space also tells the
 *  TUI that the word is complete. */
export function applyChoice(text: string, trigger: Trigger, item: PickerItem): { draft: string; caret: number } {
  const head = `${text.slice(0, trigger.start)}${item.token} `
  return { draft: head + text.slice(trigger.end).replace(/^ /, ''), caret: head.length }
}
