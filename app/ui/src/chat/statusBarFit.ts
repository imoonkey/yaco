// The texts of the status bar for the room that it has. Its font is mono, so all room is
// counted in characters, as in the terminal.
// -> See: doc/main/app/ui/chat-view.md#status-bar
import type { SessionContext } from './transcript'

export interface BarTexts {
  folder: string
  /** With its parentheses. */
  branch: string
  model: string
  context: string
  mode: string
  background: string
}

/** Between two parts. */
export const GAP = 2
/** A branch that is cut to less, with its parentheses, says nothing. */
const MIN_BRANCH = 9

/** 420000 → "420k", 1000000 → "1M". */
function formatTokens(n: number): string {
  const k = Math.round(n / 1000)
  return k < 1000 ? `${k}k` : `${Math.round(k / 100) / 10}M`
}

function usageText(tokens: SessionContext['tokens']): string {
  if (!tokens) return ''
  const { used, window, left } = tokens
  return left === null || window === null ? `${formatTokens(used)} used` : `${left}% left (${formatTokens(window)})`
}

/** The background work from long to short: "1 shell, 2 agents", "3 background tasks", "3 tasks". */
function backgroundTexts(background: SessionContext['background']): string[] {
  const kinds = (['shell', 'monitor', 'agent'] as const).map(kind => ({ kind, n: background?.[kind] ?? 0 })).filter(({ n }) => n > 0)
  const count = (n: number, name: string) => `${n} ${name}${n > 1 ? 's' : ''}`
  const all = kinds.reduce((sum, { n }) => sum + n, 0)
  if (all === 0) return ['']
  return [kinds.map(({ kind, n }) => count(n, kind)).join(', '), count(all, 'background task'), count(all, 'task')]
}

const widthOf = (...texts: string[]): number => {
  const shown = texts.filter(Boolean)
  return shown.reduce((sum, text) => sum + text.length, 0) + GAP * Math.max(0, shown.length - 1)
}

/** The first or the last characters, and no half of one. */
const firstOf = (text: string, n: number): string => [...text].slice(0, n).join('')
const lastOf = (text: string, n: number): string => [...text].slice(-n).join('')

/** The branch gives way first and is cut at its start: its end names the task. */
function fitPlace(place: SessionContext['place'], room: number): Pick<BarTexts, 'folder' | 'branch'> {
  if (!place) return { folder: '', branch: '' }
  const folder = place.path.split('/').at(-1) || place.path
  const branch = place.branch ? `(${place.branch})` : ''
  const left = room - folder.length - 1
  if (branch.length <= left) return { folder, branch }
  if (left >= MIN_BRANCH && branch) return { folder, branch: `(…${lastOf(branch, left - 2)}` }
  return { folder: folder.length <= room ? folder : `${firstOf(folder, Math.max(1, room - 1))}…`, branch: '' }
}

/** `columns` is the width of a row. With `twoRows` the place and the context are above the
 *  model, the mode and the background work; else all is in one row. */
export function fitStatusBar(context: SessionContext, columns: number, twoRows: boolean): BarTexts {
  const { model = '', effort, tokens, place } = context
  // Codex logs the model before its first answer: a session with no number yet does not say it.
  const name = tokens === undefined ? '' : model
  const fullName = name && effort ? `${name} ${effort}` : name
  const usage = usageText(tokens)
  const mode = context.mode?.text ?? ''
  const [full, ...shorter] = backgroundTexts(context.background)
  // The effort gives way first, then the kinds of the background work.
  const choices = [{ model: fullName, background: full! }, ...[full!, ...shorter].map(background => ({ model: name, background }))]
  const chosen = twoRows ? choices.find(c => widthOf(c.model, mode, c.background) <= columns) ?? choices.at(-1)! : choices[0]!
  const others = twoRows ? [usage] : [chosen.model, usage, mode, chosen.background]
  const taken = widthOf(...others)
  return { ...fitPlace(place, columns - taken - (taken > 0 ? GAP : 0)), ...chosen, context: usage, mode }
}
