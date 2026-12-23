// The chat transcript as data: page merge, tool grouping, sent-message match and
// the frozen tail. Pure — the hook and the components only hold and draw it.
// -> See: doc/main/app/ui/chat-view.md

export type ToolAction = 'run' | 'edit' | 'read' | 'other'

/** `key` is `<byte offset of the log record>:<n>`, the same in every read. */
export type ChatItem = { key: string; ts: string | null } & (
  | { kind: 'user' | 'assistant' | 'notice' | 'recap'; text: string }
  | { kind: 'interrupted' }
  | { kind: 'tool'; callId: string; action: ToolAction; name: string; summary: string; input: string }
  | { kind: 'tool_result'; callId: string; text: string; isError: boolean }
)
type ToolItem = Extract<ChatItem, { kind: 'tool' }>
type ToolResultItem = Extract<ChatItem, { kind: 'tool_result' }>
export type MessageItem = Exclude<ChatItem, ToolItem | ToolResultItem>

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

/** Where the log was when a Stop left text in the input box of the terminal. */
export interface HeldInput {
  /** The `statusEnteredAt` at that time. */
  status: string
  logId: string | null
  end: number
}

/** The agent has worked on a message newer than that, or the log is another one. What a
 *  stopped turn still logs is no such work: no message comes before it. */
export function isAnswered(page: ChatPage, held: HeldInput): boolean {
  if (page.logId !== held.logId) return true
  const asked = page.items.findIndex(item => item.kind === 'user' && offsetOf(item) >= held.end)
  return asked !== -1 && page.items.slice(asked + 1).some(item => item.kind === 'assistant' || item.kind === 'tool')
}

// --- Pages ------------------------------------------------------------------

/** The pages read so far, joined. `epoch` changes when a page replaces them: view
 *  state taken from the old content means nothing in the new. */
export interface Transcript extends ChatPage {
  epoch: number
}

/** Merge the answer to a poll that asked for what came after `held`. A page that
 *  does not continue it — another log, a truncated one, a long gap — replaces it. */
export function mergeNewer(held: Transcript | null, page: ChatPage): Transcript {
  if (!held || page.logId !== held.logId || page.start !== held.end) {
    return { ...page, epoch: (held?.epoch ?? 0) + 1 }
  }
  if (page.end === held.end) return held
  return { ...held, items: [...held.items, ...page.items], end: page.end }
}

/** Put the page before `held` in front of it, or null when they do not join: the
 *  log changed in between and `held` is stale. */
export function mergeOlder(held: Transcript, page: ChatPage): Transcript | null {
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
  | { kind: 'message'; key: string; item: MessageItem }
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
  ['edit', n => `made ${n} ${n === 1 ? 'edit' : 'edits'}`],
  ['read', n => `looked up ${n} ${n === 1 ? 'item' : 'items'}`],
  ['other', n => `used ${n} ${n === 1 ? 'tool' : 'tools'}`],
]

/** "Ran 6 commands, made 3 edits". It counts calls: how many files one touched is
 *  not in the data of both providers. */
export function toolGroupLabel(calls: ToolCall[]): string {
  const parts = ACTION_TEXT.flatMap(([action, text]) => {
    const count = calls.filter(call => call.tool.action === action).length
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
  /** Names of its images on the server. */
  images?: string[]
  state: 'sending' | 'pending' | 'unconfirmed'
  /** The agent was at work when it was sent, so it waits its turn. */
  queued: boolean
  /** The log and its end when the message was sent: it is recorded after that. */
  logId: string | null
  after: number
  /** The log shows this text although the request is still out. Another client can
   *  have sent the same, so only the answer to the request settles the message. */
  seen?: true
}

/** `page` reaches back to where the message was sent, or nobody waits for that: it is
 *  given up, or was sent to another log. */
export const isCovered = (message: SentMessage, page: ChatPage): boolean =>
  message.state === 'unconfirmed'
  || (message.logId !== null && message.logId !== page.logId)
  || message.after >= page.start

/** With an image it is a message, maybe about a path: only its own record settles it. */
export const isCommand = ({ text, images }: SentMessage): boolean => text.startsWith('/') && !images?.length

/** What the log has in the text for each image. */
export const IMAGE_MARK = /(\[Image #\d+\])/
/** The text as the user typed it. */
export const withoutImages = (text: string) => text.replace(new RegExp(IMAGE_MARK, 'g'), '').trim()

/** What a record and its message have in common: the words, and how many images. */
const contentKey = (text: string): string =>
  `${text.split(IMAGE_MARK).length} ${withoutImages(text).replace(/\s+/g, ' ')}`

/** The text as the log will have it, but for the numbers of the images. */
const asLogged = ({ text, images = [] }: SentMessage): string => text + ' [Image #0]'.repeat(images.length)

/** The sent messages that `page` does not show. A logged message settles one sent
 *  message, and those sent after it can only match later records, so the same text
 *  sent twice waits for two. It settles several when it is their texts in a row: Codex
 *  submits what waited during a `/compact` as one message. A new log drops them, because their offsets say nothing
 *  about it, but not one that is still on its way: its text may have to come back.
 *  A message sent before there was a log belongs to the first one. A waiting message is
 *  not matched before the log is read back to where it was sent, and neither are those
 *  after it: they could take each other's record.
 *  Codex does not log a slash command, so any later record settles one, unless it
 *  waits behind a turn that writes records of its own. */
export function unsettled(sent: SentMessage[], page: ChatPage): SentMessage[] {
  let floor = 0
  /** Messages before this index are settled by a record of several. */
  let joined = 0
  const uncovered = sent.findIndex(message => !isCovered(message, page))
  const recordOf = (text: string, after: number) => page.items.find(item =>
    item.kind === 'user' && offsetOf(item) >= after && contentKey(item.text) === contentKey(text))

  const open = sent.flatMap((message, i) => {
    if (i < joined) return []
    const sending = message.state === 'sending'
    if (message.logId !== null && message.logId !== page.logId) return sending ? [message] : []
    if (message.seen || (uncovered !== -1 && i >= uncovered)) return [message]
    const after = Math.max(message.after, floor)
    const text = asLogged(message)
    const match = recordOf(text, after)
    if (match) {
      floor = offsetOf(match) + 1
      return sending ? [{ ...message, seen: true as const }] : []
    }
    for (let end = i + 1, row = text; !sending && end < sent.length && sent[end]!.state !== 'sending'; end++) {
      row += ` ${asLogged(sent[end]!)}`
      const record = recordOf(row, Math.max(sent[end]!.after, floor))
      if (!record) continue
      floor = offsetOf(record) + 1
      joined = end + 1
      return []
    }
    const waits = message.queued && message.state === 'pending'
    if (isCommand(message) && !sending && !waits && page.items.some(item => offsetOf(item) >= after)) return []
    return [after === message.after && message.logId === page.logId ? message : { ...message, after, logId: page.logId }]
  })
  return open.length === sent.length && open.every((message, i) => message === sent[i]) ? sent : open
}

// --- Frozen tail ------------------------------------------------------------

/** What the end of the list showed when the user scrolled away from it. The
 *  scroller is anchored at the bottom, so anything added there moves the text the
 *  user reads. */
export interface FrozenTail {
  end: number
  sent: SentMessage[]
}

/** The list to draw, and whether the freeze hides something newer. */
export function visibleTail(page: ChatPage, sent: SentMessage[], frozen: FrozenTail | null): {
  items: ChatItem[]; sent: SentMessage[]; hasNew: boolean
} {
  if (!frozen) return { items: page.items, sent, hasNew: false }
  const items = page.items.filter(item => offsetOf(item) < frozen.end)
  return { items, sent: frozen.sent, hasNew: items.length < page.items.length }
}
