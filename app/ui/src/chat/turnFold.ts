// The work of a turn that is over folds to one line when the user sends the next prompt. What a row
// does depends only on the rows below it, so an older page changes nothing that is drawn.
import { callsOf, isPrompt, type ChatBlock } from './transcript'

export interface TurnFold {
  kind: 'fold'
  key: string
  blocks: ChatBlock[]
  steps: number
  messages: number
  durationMs?: number
}
export type ChatRow = ChatBlock | TurnFold

const messageOf = (block: ChatBlock | undefined) => (block?.kind === 'message' ? block.item : undefined)
const isText = (block: ChatBlock) => messageOf(block)?.kind === 'assistant'
const isTurnEnd = (block: ChatBlock) => messageOf(block)?.kind === 'turn_end'
const isBoundary = (block: ChatBlock) => isPrompt(messageOf(block))
/** The agent waits for the user here. */
const asks = (block: ChatBlock | undefined) => {
  const item = messageOf(block)
  return item?.kind === 'assistant' && (item.callId ?? item.asks ?? item.isPlan) !== undefined
}

/** They give a file or a picture to the user. */
const DELIVERS: ReadonlySet<string> = new Set(['SendUserFile', 'image_gen.generation'])

function isKept(block: ChatBlock, next: ChatBlock | undefined, working: ReadonlySet<string>): boolean {
  if (block.kind === 'subagents') return block.items.some(({ callId }) => working.has(callId))
  if (block.kind === 'tools') return callsOf(block.steps).some(({ tool }) => DELIVERS.has(tool.name))
  const { item } = block
  switch (item.kind) {
    case 'assistant':
      return asks(block) || asks(next)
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

/** From where on a turn is its answer, with all that comes after its last text. */
function answerFrom(turn: ChatBlock[]): number {
  let from = turn.findLastIndex(isText)
  if (from === -1) return 0
  while (turn[from - 1]?.kind === 'message' && !isTurnEnd(turn[from - 1]!)) from--
  return from
}

/** One row stays as it is, but not at a cut: an older page can bring what belongs to it. */
function foldOf(blocks: ChatBlock[], next: ChatBlock, isCut: boolean): ChatRow[] {
  const hidden = blocks.filter(block => !isTurnEnd(block))
  if (hidden.length < (isCut ? 1 : 2)) return blocks
  const end = blocks.map(messageOf).findLast(item => item?.kind === 'turn_end')
  const steps = hidden.reduce((sum, block) => sum + (block.kind === 'tools' ? callsOf(block.steps).length : block.kind === 'subagents' ? block.items.length : 0), 0)
  return [{ kind: 'fold', key: `${next.key} fold`, blocks, steps, messages: hidden.filter(isText).length, ...(end?.kind === 'turn_end' && { durationMs: end.durationMs }) }]
}

/** `next` is the row below the turn. */
function foldTurn(turn: ChatBlock[], next: ChatBlock, working: ReadonlySet<string>, isCut: boolean): ChatRow[] {
  const rows: ChatRow[] = []
  let run: ChatBlock[] = []
  const answer = answerFrom(turn)
  const close = (below: ChatBlock) => {
    rows.push(...foldOf(run, below, isCut && rows.length === 0))
    run = []
  }
  turn.forEach((block, i) => {
    const isSaid = block.kind === 'message' && !isTurnEnd(block) && i >= answer
    const kept = isSaid || isKept(block, turn[i + 1], working)
    if (!kept) {
      run.push(block)
      return
    }
    close(block)
    rows.push(block)
  })
  close(next)
  return rows
}

/** `working`: the calls whose subagents still run. `isCut`: there is more above that is not loaded. */
export function foldTurns(blocks: ChatBlock[], working: ReadonlySet<string>, isCut: boolean): ChatRow[] {
  const newest = blocks.findLastIndex(block => messageOf(block)?.kind === 'user')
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

/** The folds between a prompt and the next one. */
export function foldsAfter(rows: ChatRow[], prompt: string): string[] {
  const from = rows.findIndex(({ key }) => key === prompt) + 1
  const length = rows.slice(from).findIndex(row => row.kind === 'message' && row.item.kind === 'user')
  return rows.slice(from, length === -1 ? undefined : from + length).filter(({ kind }) => kind === 'fold').map(({ key }) => key)
}
