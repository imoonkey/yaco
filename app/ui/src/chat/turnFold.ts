// The work of a turn that is over folds to one line when the user sends the next prompt. What a row
// does depends only on the rows below it, so an older page changes nothing that is drawn.
import { asks, callsOf, isCompaction, isPrompt, isText, loggedAnswer, toBlocks, visibleItems, type ChatBlock, type ChatItem, type Transcript } from './transcript'

export interface TurnFold {
  kind: 'fold'
  key: string
  /** The same for all folds of a turn: they open together. */
  id: string
  blocks: ChatBlock[]
  steps: number
  messages: number
  durationMs?: number
}
export type ChatRow = ChatBlock | TurnFold

const messageOf = (block: ChatBlock) => (block.kind === 'message' ? block.item : undefined)
const isTurnEnd = (block: ChatBlock) => messageOf(block)?.kind === 'turn_end'
const isMessage = (block: ChatBlock) => block.kind === 'message' && !isTurnEnd(block)
const isUser = (block: ChatBlock) => messageOf(block)?.kind === 'user'
const isBoundary = (block: ChatBlock) => isPrompt(messageOf(block))

/** They give a file or a picture to the user. */
const DELIVERS: ReadonlySet<string> = new Set(['SendUserFile', 'image_gen.generation'])

/** A dialog can stand beside other calls, and its answer is below them. */
const isNoCall = (block: ChatBlock): boolean => block.kind !== 'tools'

function isKept(block: ChatBlock, next: ChatBlock | undefined, working: ReadonlySet<string>): boolean {
  if (block.kind === 'subagents') return block.items.some(({ callId }) => working.has(callId))
  if (block.kind === 'tools') return callsOf(block.steps).some(({ tool }) => DELIVERS.has(tool.name))
  const { item } = block
  switch (item.kind) {
    case 'assistant':
      return asks(block) || (next !== undefined && asks(next))
    case 'info':
      return item.answers !== undefined
    case 'notice':
      return item.isError === true
    case 'turn_end':
      return false
    default:
      return true
  }
}

/** Each answer with the messages directly before it, and all messages after the last one. A turn has
 * several when the agent went on by itself, for example at the end of a background command. */
function saidIn(turn: ChatBlock[]): ReadonlySet<ChatBlock> {
  const last = turn.findLastIndex(isText)
  const said = new Set(turn.slice(last + 1).filter(isMessage))
  for (let i = last, isAnswer = false; i >= 0; i--) {
    const block = turn[i]!
    isAnswer = isMessage(block) && (isAnswer || i === last || (block.kind === 'message' && block.isAnswer === true))
    if (isAnswer) said.add(block)
  }
  return said
}

/** One row stays as it is, but not at a cut: an older page can bring what belongs to it. */
function foldOf(blocks: ChatBlock[], next: ChatBlock, id: string, isCut: boolean): ChatRow[] {
  const hidden = blocks.filter(block => !isTurnEnd(block))
  if (hidden.length < (isCut ? 1 : 2)) return blocks
  const end = blocks.map(messageOf).findLast(item => item?.kind === 'turn_end')
  const steps = hidden.reduce((sum, block) => sum + (block.kind === 'tools' ? callsOf(block.steps).length : block.kind === 'subagents' ? block.items.length : 0), 0)
  return [{ kind: 'fold', key: `${next.key} fold`, id, blocks, steps, messages: hidden.filter(isText).length, ...(end?.kind === 'turn_end' && { durationMs: end.durationMs }) }]
}

/** `next` is the row below the turn. */
function foldTurn(turn: ChatBlock[], next: ChatBlock, working: ReadonlySet<string>, isCut: boolean): ChatRow[] {
  const rows: ChatRow[] = []
  let run: ChatBlock[] = []
  const said = saidIn(turn)
  const close = (below: ChatBlock) => {
    rows.push(...foldOf(run, below, `fold ${next.key}`, isCut && rows.length === 0))
    run = []
  }
  turn.forEach((block, i) => {
    if (!said.has(block) && !isKept(block, turn.slice(i + 1).find(isNoCall), working)) {
      run.push(block)
      return
    }
    close(block)
    rows.push(block)
  })
  close(next)
  return rows
}

/** `working`: the calls whose subagents still run. `isCut`: there is more above that is not loaded.
 * `newest`: the turns above this prompt fold. */
export function foldTurns(blocks: ChatBlock[], working: ReadonlySet<string>, isCut: boolean, newest = blocks.findLastIndex(isUser)): ChatRow[] {
  if (newest === -1) return blocks
  const rows: ChatRow[] = []
  let from = 0
  for (let i = 0; i <= newest; i++) {
    if (!isBoundary(blocks[i]!)) continue
    rows.push(...foldTurn(blocks.slice(from, i), blocks[i]!, working, isCut && from === 0), blocks[i]!)
    from = i + 1
  }
  return [...rows, ...blocks.slice(from)]
}

/** The first prompt after the end of a turn, in what both lists end with. No row goes over it. None when
 * something above it changes a row below. */
function seamIn(items: ChatItem[], before: ChatItem[]): number {
  let own = items.length
  for (let i = before.length; own > 0 && i > 0 && items[own - 1] === before[i - 1]; i--) own--
  const seam = items.findIndex((_, i) => i > own && isPrompt(items[i]) && (items[i - 1]!.kind === 'turn_end' || items[i - 1]!.kind === 'interrupted'))
  const above = items.slice(0, seam)
  if (above.findLast(item => item.kind === 'compact_sizes' || isCompaction(item))?.kind === 'compact_sizes') return -1
  const started = new Set(above.flatMap(item => (item.kind === 'subagent' ? item.callId : [])))
  return items.slice(seam).some(item => item.kind === 'notice' && item.finished !== undefined && started.has(item.finished)) ? -1 : seam
}

/** Keeps the last rows below the seam, and computes only those above it. */
export function rowsBuilder() {
  let last: { items: ChatItem[]; end: ChatItem | undefined; working: string; blocks: ChatBlock[]; rows: ChatRow[] } | null = null
  return (items: ChatItem[], logged: ChatItem[], working: ReadonlySet<string>, isCut: boolean): { blocks: ChatBlock[]; rows: ChatRow[] } => {
    const now = { items, end: logged.at(-1), working: [...working].join(' ') }
    const seam = last?.end === now.end && last?.working === now.working ? seamIn(items, last!.items) : -1
    if (seam === -1) {
      const blocks = toBlocks(items, logged)
      last = { ...now, blocks, rows: foldTurns(blocks, working, isCut) }
      return last
    }
    const { key } = items[seam]!
    const below = last!.blocks.slice(last!.blocks.findIndex(block => block.key === key))
    // A call can have its result below the seam.
    const above = toBlocks([...items.slice(0, seam), ...items.slice(seam).filter(({ kind }) => kind === 'tool_result')], logged)
    last = {
      ...now,
      blocks: [...above, ...below],
      rows: [...foldTurns([...above, below[0]!], working, isCut, below.some(isUser) ? above.length : undefined), ...last!.rows.slice(last!.rows.findIndex(row => row.key === key) + 1)],
    }
    return last
  }
}

/** The row itself, or the fold that it is in. */
export const holds = (row: ChatRow, key: string): boolean =>
  row.key === key || (row.kind === 'fold' && row.blocks.some(block => block.key === key))

export const foldWith = (rows: ChatRow[], key: string): TurnFold | undefined =>
  rows.find((row): row is TurnFold => row.kind === 'fold' && holds(row, key))

/** Where a live text that was held at `end` is now, with its turn open. Null: not in the log yet. */
export function loggedPlace(page: Transcript, end: number, openRows: ReadonlySet<string>, working: ReadonlySet<string>): { key: string; end: number; openRows: ReadonlySet<string> } | null {
  const blocks = toBlocks(visibleItems(page.items, page.end), page.items)
  const key = loggedAnswer(blocks, end)
  if (key === undefined) return null
  const fold = foldWith(foldTurns(blocks, working, page.start > 0), key)
  return { key, end: page.end, openRows: fold ? new Set([...openRows, fold.id]) : openRows }
}

/** Null when the turn of the prompt has no fold. */
export function turnFoldId(rows: ChatRow[], prompt: string): string | null {
  const from = rows.findIndex(({ key }) => key === prompt) + 1
  const row = rows.slice(from).find(row => row.kind === 'fold' || isBoundary(row))
  return row?.kind === 'fold' ? row.id : null
}
