// The chat transcript as data: page merge, tool grouping, sent-message match and
// the frozen tail. Pure — the hook and the components only hold and draw it.
// -> See: doc/main/app/ui/chat-view.md

export type ToolAction = 'run' | 'edit' | 'read' | 'other'

/** `key` is `<byte offset of the log record>:<n>`, the same in every read. */
export type ChatItem = { key: string; ts: string | null } & (
  | { kind: 'user' | 'assistant' | 'notice'; text: string }
  | { kind: 'interrupted' }
  | { kind: 'tool'; callId: string; action: ToolAction; name: string; summary: string; input: string }
  | { kind: 'tool_result'; callId: string; text: string; isError: boolean }
)
type ToolItem = Extract<ChatItem, { kind: 'tool' }>
type ToolResultItem = Extract<ChatItem, { kind: 'tool_result' }>

/** A byte range of one log. `logId` names the log file and is null while the
 *  session has none; offsets of two logs do not compare. `start === 0` means
 *  that nothing is older. */
export interface ChatPage {
  logId: string | null
  items: ChatItem[]
  start: number
  end: number
}

export const offsetOf = (item: ChatItem): number => Number.parseInt(item.key, 10)

// --- Pages ------------------------------------------------------------------

/** Merge the answer to a poll that asked for what came after `held`. A page that
 *  does not continue it — another log, a truncated one, a long gap — replaces it. */
export function mergeNewer(held: ChatPage | null, page: ChatPage): ChatPage {
  if (!held || page.logId !== held.logId || page.start !== held.end) return page
  if (page.end === held.end) return held
  return { ...held, items: [...held.items, ...page.items], end: page.end }
}

/** Put the page before `held` in front of it, or null when they do not join: the
 *  log changed in between and `held` is stale. */
export function mergeOlder(held: ChatPage, page: ChatPage): ChatPage | null {
  if (page.logId !== held.logId || page.end !== held.start) return null
  return { ...held, items: [...page.items, ...held.items], start: page.start }
}

// --- Blocks -----------------------------------------------------------------

export interface ToolCall {
  tool: ToolItem
  /** Absent while the call runs. */
  result?: ToolResultItem
}

export type ChatBlock =
  | { kind: 'message'; key: string; item: Exclude<ChatItem, ToolItem | ToolResultItem> }
  | { kind: 'tools'; key: string; calls: ToolCall[] }

/** Items as they are drawn: a run of tool calls is one block, and a result sits
 *  with its call. A result whose call is not loaded is dropped. */
export function toBlocks(items: ChatItem[]): ChatBlock[] {
  const results = new Map<string, ToolResultItem>()
  for (const item of items) if (item.kind === 'tool_result') results.set(item.callId, item)

  const blocks: ChatBlock[] = []
  for (const item of items) {
    if (item.kind === 'tool_result') continue
    if (item.kind !== 'tool') {
      blocks.push({ kind: 'message', key: item.key, item })
      continue
    }
    const call: ToolCall = { tool: item, result: results.get(item.callId) }
    const last = blocks.at(-1)
    if (last?.kind === 'tools') last.calls.push(call)
    else blocks.push({ kind: 'tools', key: item.key, calls: [call] })
  }
  return blocks
}

const ACTION_TEXT: [ToolAction, (n: number) => string][] = [
  ['run', n => `ran ${n} ${n === 1 ? 'command' : 'commands'}`],
  ['edit', n => `edited ${n} ${n === 1 ? 'file' : 'files'}`],
  ['read', n => `looked up ${n} ${n === 1 ? 'item' : 'items'}`],
  ['other', n => `used ${n} ${n === 1 ? 'tool' : 'tools'}`],
]

/** "Ran 6 commands, edited 3 files". Edits count files, not calls. */
export function toolGroupLabel(calls: ToolCall[]): string {
  const parts = ACTION_TEXT.flatMap(([action, text]) => {
    const summaries = calls.filter(c => c.tool.action === action).map(c => c.tool.summary)
    const count = action === 'edit'
      ? new Set(summaries.flatMap(files => files.split(', '))).size
      : summaries.length
    return count > 0 ? [text(count)] : []
  })
  const label = parts.join(', ')
  return label.charAt(0).toUpperCase() + label.slice(1)
}

// --- Sent messages ----------------------------------------------------------

/** A message on its way from the composer to the log. */
export interface SentMessage {
  id: number
  text: string
  state: 'sending' | 'pending' | 'unconfirmed'
  /** The log and its end when the message was sent: it is recorded after that. */
  logId: string | null
  after: number
}

const normalized = (text: string) => text.replace(/\s+/g, ' ').trim()

/** The sent messages that the log does not show yet. Each logged message settles
 *  one sent message, so the same text sent twice waits for two. A new log drops
 *  them all: their offsets say nothing about it. */
export function openMessages(sent: SentMessage[], page: ChatPage | null): SentMessage[] {
  if (sent.length === 0 || !page) return sent
  const settled = new Set<string>()
  return sent.filter(message => {
    if (message.logId !== page.logId) return false
    const text = normalized(message.text)
    const match = page.items.find(item =>
      item.kind === 'user' && offsetOf(item) >= message.after
      && !settled.has(item.key) && normalized(item.text) === text)
    if (match) settled.add(match.key)
    return !match
  })
}

// --- Frozen tail ------------------------------------------------------------

/** What the end of the list showed when the user scrolled away from it. The
 *  scroller is anchored at the bottom, so anything added there moves the text the
 *  user reads. */
export interface FrozenTail {
  logId: string | null
  end: number
  open: SentMessage[]
}

/** The list to draw. `frozen` tells whether the freeze still holds: it does not
 *  outlive the content it was taken from. */
export function visibleTail(page: ChatPage, open: SentMessage[], frozen: FrozenTail | null): {
  items: ChatItem[]; open: SentMessage[]; frozen: boolean; hasNew: boolean
} {
  if (!frozen || frozen.logId !== page.logId || frozen.end < page.start) {
    return { items: page.items, open, frozen: false, hasNew: false }
  }
  const items = page.items.filter(item => offsetOf(item) < frozen.end)
  return { items, open: frozen.open, frozen: true, hasNew: items.length < page.items.length }
}
