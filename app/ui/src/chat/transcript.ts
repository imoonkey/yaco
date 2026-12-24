// The chat transcript as data: page merge, tool grouping, sent-message match and
// the frozen tail. Pure — the hook and the components only hold and draw it.
// -> See: doc/main/app/ui/chat-view.md

import type { LiveText } from './live'

export type ToolAction = 'run' | 'edit' | 'read' | 'other'

/** `key` is `<byte offset of the log record>:<n>`, the same in every read. All from
 *  `leaves` (an offset) up to the item is a branch of the conversation that was left; a
 *  `branch` says only that. `folder` is where the agent worked, relative to the folder of
 *  the session; absent for that one, null when nobody knows. */
export type ChatItem = { key: string; ts: string | null; leaves?: number; folder?: string | null } & (
  | { kind: 'user' | 'notice' | 'recap'; text: string }
  /** What another agent sent, with the name of its session. */
  | { kind: 'agent'; from: string; text: string }
  | { kind: 'assistant'; text: string; questions?: AskedQuestion[]; callId?: string }
  /** `answers`: the `callId` of the questions that this reply in the terminal ends. */
  | { kind: 'info'; text: string; answers?: string[] }
  | { kind: 'thought'; text: string }
  | { kind: 'interrupted' | 'branch' }
  /** Where the agent started a subagent. */
  | { kind: 'subagent'; callId: string; name: string; role?: string; agentId?: string }
  /** What it does from here on. It draws nothing: `subagents.ts` joins it to its row. */
  | { kind: 'subagent_state'; agentId: string; callId?: string; state: 'running' | 'done' | 'failed' | 'stopped'; durationMs?: number }
  | { kind: 'turn_end'; durationMs: number }
  | { kind: 'tool'; callId: string; action: ToolAction; name: string; summary: string; input: string; path?: string }
  | { kind: 'tool_result'; callId: string; text: string; isError: boolean; diff?: Diff; exitCode?: number; durationMs?: number }
)
/** A question that does not stop the agent. With no options it wants free text. */
export interface AskedQuestion {
  title: string
  options: string[]
}
/** Lines with their signs under headings. The counts are of the whole change, the text
 *  can miss its middle. */
export interface Diff {
  text: string
  added: number
  removed: number
}
type ItemOf<K extends ChatItem['kind']> = ChatItem & { kind: K }
type ToolItem = ItemOf<'tool'>
type ToolResultItem = ItemOf<'tool_result'>
export type ThoughtItem = ItemOf<'thought'>
export type SubagentItem = ItemOf<'subagent'>
export type MessageItem = Exclude<ChatItem, ToolItem | ToolResultItem | ThoughtItem | SubagentItem | ItemOf<'branch' | 'subagent_state'>>

/** A byte range of one log. `logId` names the log file and is null while the
 *  session has none; offsets of two logs do not compare. `start === 0` means
 *  that nothing is older. */
export interface ChatPage {
  logId: string | null
  items: ChatItem[]
  start: number
  end: number
  context: SessionContext
  /** Whose log it is, when it is not that of the session. */
  subagent?: { name: string; role?: string; callId?: string }
}

/** The state of the session, as far as a page says something about it. The newest page says
 *  all that is known. */
export interface SessionContext {
  /** Names the process of the agent. */
  process?: string
  model?: string
  effort?: string | null
  /** Null after a compact, until the next answer. */
  tokens?: {
    used: number
    window: number | null
    /** Percent, as the terminal shows it. */
    left: number | null
  } | null
  /** Null for the default mode, and when it is not known. */
  mode?: { text: string; tone: 'bypass' | 'edits' | 'auto' | 'plan' | 'read' } | null
  /** Where the agent works; null when it is not known. */
  place?: { path: string; branch: string | null } | null
  /** What runs in the background; null when it is not known. */
  background?: { shell?: number; monitor?: number; agent?: number } | null
}

export const offsetOf = (item: ChatItem): number => Number.parseInt(item.key, 10)

/** A line beside the conversation, the end of a turn, or a new branch is no event of it: it answers
 *  nothing, and what was the last event before it still is. */
const isEvent = (item: ChatItem): boolean => item.kind !== 'info' && item.kind !== 'turn_end' && item.kind !== 'branch' && item.kind !== 'subagent_state'

/** The agent gets to work on it, whoever sent it. */
export const isPrompt = (item: ChatItem | undefined): boolean => item?.kind === 'user' || item?.kind === 'agent'

export const lastEvent = (page: ChatPage): ChatItem | undefined => page.items.findLast(isEvent)

/** The newest message with questions that nothing answers yet: neither a message of the user
 *  nor a reply in the terminal, which can also be to an older question. It outlives its turn,
 *  because the agent takes a late answer too, but not a Stop. */
export function openQuestion(items: ChatItem[]): (Extract<ChatItem, { kind: 'assistant' }> & { questions: AskedQuestion[] }) | null {
  const last = items.findLast(item => item.kind === 'user' || item.kind === 'interrupted' || (item.kind === 'assistant' && item.questions))
  if (last?.kind !== 'assistant') return null
  const isAnswered = items.some(item => item.kind === 'info' && item.answers?.includes(last.callId!))
  return isAnswered ? null : { ...last, questions: last.questions! }
}

/** The text to show above the buttons of one question: without the list of the options, when
 *  the text is nothing more than the question and that list. */
export function textAboveChoices({ text, questions }: { text: string; questions: AskedQuestion[] }): string {
  const [{ title, options }] = questions as [AskedQuestion]
  return text === [title, ...options.map(option => `- ${option}`)].join('\n') ? title : text
}

/** Where the turn that is under way can start: after the last one that ended. */
export const openTurnStart = (items: ChatItem[]): number => {
  const end = items.findLast(item => item.kind === 'interrupted' || item.kind === 'turn_end')
  return end ? offsetOf(end) : 0
}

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
  const asked = page.items.findIndex(item => isPrompt(item) && offsetOf(item) >= held.end)
  return asked !== -1 && page.items.slice(asked + 1).some(item => item.kind === 'assistant' || item.kind === 'tool' || item.kind === 'subagent')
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
  // The branch and the background work change without a new record.
  // Another process, after a resume, has a mode of its own.
  const inherited = page.context.process === held.context.process ? held.context : { ...held.context, mode: null }
  const merged = { ...inherited, ...page.context }
  const context = JSON.stringify(merged) === JSON.stringify(held.context) ? held.context : merged
  if (page.end === held.end) return context === held.context ? held : { ...held, context }
  return { ...held, items: [...held.items, ...page.items], end: page.end, context }
}

/** Put the page before `held` in front of it, or null when they do not join: the
 *  log changed in between and `held` is stale. */
export function mergeOlder(held: Transcript, page: ChatPage): Transcript | null {
  if (page.logId !== held.logId || page.end !== held.start) return null
  return { ...held, items: [...page.items, ...held.items], start: page.start }
}

/** What the agent has in its context. A prompt that was taken back or rewound stays in the
 *  log, with all that came of it. For drawing only: a left record still proves that a sent
 *  message arrived. */
export function liveItems(items: ChatItem[]): ChatItem[] {
  const live: ChatItem[] = []
  for (const item of items) {
    const { kind, leaves } = item
    if (leaves !== undefined) while (live.length > 0 && offsetOf(live.at(-1)!) >= leaves) live.pop()
    if (kind !== 'branch') live.push(item)
  }
  return live
}

/** Where the agent works now, as the `folder` of an item. Only what it wrote says it: a
 *  result has none. */
export const lastFolder = (items: ChatItem[]): ChatItem['folder'] =>
  items.findLast(({ kind }) => kind === 'assistant' || kind === 'tool' || kind === 'subagent' || kind === 'thought')?.folder

// --- Blocks -----------------------------------------------------------------

export interface ToolCall {
  tool: ToolItem
  /** Absent while the call runs, and for good when the log has none. */
  result?: ToolResultItem
}

/** A row of a tool group. A thought between two calls does not part them. */
export type ToolStep = ToolCall | { thought: ThoughtItem }

export const callsOf = (steps: ToolStep[]): ToolCall[] => steps.filter(step => 'tool' in step)

export type ChatBlock =
  | { kind: 'message'; key: string; item: MessageItem }
  | { kind: 'tools'; key: string; steps: ToolStep[] }
  /** Started one after another, so most often at work at the same time. */
  | { kind: 'subagents'; key: string; items: SubagentItem[] }

const MESSAGE_KINDS: Record<Exclude<MessageItem['kind'], 'branch'>, true> = {
  user: true, agent: true, assistant: true, notice: true, recap: true, info: true, interrupted: true, turn_end: true,
}

/** A shorter turn needs no line that says how long it took. */
const TURN_END_MIN_MS = 10_000

/** Items as they are drawn: a run of tool calls is one block, and a result sits
 *  with its call. A result whose call is not loaded is dropped. */
export function toBlocks(items: ChatItem[]): ChatBlock[] {
  const results = new Map<string, ToolResultItem>()
  for (const item of items) if (item.kind === 'tool_result') results.set(item.callId, item)

  const blocks: ChatBlock[] = []
  for (const item of items) {
    if (item.kind === 'tool_result' || item.kind === 'branch' || item.kind === 'subagent_state') continue
    if (item.kind === 'turn_end' && item.durationMs < TURN_END_MIN_MS) continue
    if (item.kind === 'subagent') {
      const last = blocks.at(-1)
      if (last?.kind === 'subagents') last.items.push(item)
      else blocks.push({ kind: 'subagents', key: item.key, items: [item] })
      continue
    }
    if (item.kind !== 'tool' && item.kind !== 'thought') {
      // A server that is newer than this page can send a kind that it does not know.
      if (item.kind in MESSAGE_KINDS) blocks.push({ kind: 'message', key: item.key, item })
      continue
    }
    const step: ToolStep = item.kind === 'thought' ? { thought: item } : { tool: item, result: results.get(item.callId) }
    const last = blocks.at(-1)
    if (last?.kind === 'tools') last.steps.push(step)
    else blocks.push({ kind: 'tools', key: item.key, steps: [step] })
  }
  return blocks
}

const ACTION_TEXT: Record<ToolAction, { done: string; running: string; noun: string }> = {
  run: { done: 'ran', running: 'running', noun: 'command' },
  edit: { done: 'made', running: 'making', noun: 'edit' },
  read: { done: 'looked up', running: 'looking up', noun: 'item' },
  other: { done: 'used', running: 'using', noun: 'tool' },
}

/** The exit code of a command. An error text of another call can start as if it had one. */
export const exitCodeOf = ({ tool, result }: ToolCall): number | undefined => (tool.action === 'run' ? result?.exitCode : undefined)

/** `done`: the log proves that the call was carried out. One with no result can be lost if
 *  it does not run now, and one that failed can have been declined, unless it has an exit
 *  code: those are `requested`. */
function stateOf(call: ToolCall, running: ReadonlySet<string>): 'done' | 'running' | 'requested' {
  if (!call.result) return running.has(call.tool.callId) ? 'running' : 'requested'
  return !call.result.isError || exitCodeOf(call) !== undefined ? 'done' : 'requested'
}

/** "Ran 6 commands, made 3 edits", "Ran 2 commands, running 1". It counts calls: how many
 *  files one touched is not in the data of both providers. */
export function toolGroupLabel(steps: ToolStep[], running: ReadonlySet<string>): string {
  const calls = callsOf(steps)
  if (calls.length === 0) return 'Thought'
  const parts = (['done', 'running', 'requested'] as const).flatMap(state => (Object.keys(ACTION_TEXT) as ToolAction[]).flatMap((action) => {
    const n = calls.filter(call => call.tool.action === action && stateOf(call, running) === state).length
    return n > 0 ? [{ state, action, n }] : []
  })).map(({ state, action, n }, i, all) => {
    const { noun, ...verbs } = ACTION_TEXT[action]
    const verb = state === 'requested' ? state : verbs[state]
    return state === 'running' && all[i - 1]?.action === action ? `${verb} ${n}` : `${verb} ${n} ${noun}${n === 1 ? '' : 's'}`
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

/** The records that can be of a sent message, with their text. The user can paste marks of
 *  agents into the composer, and each mark of a record is an item. */
function typedRecords(items: ChatItem[]): { offset: number; text: string }[] {
  const records: { offset: number; text: string }[] = []
  for (const item of items) {
    const offset = offsetOf(item)
    if (item.kind === 'user') records.push({ offset, text: item.text })
    if (item.kind !== 'agent') continue
    // An end tag in the text has one backslash more in the log.
    const text = item.text.replace(/<(\\*)\/yaco-message>/g, '<\\$1/yaco-message>')
    const mark = `<yaco-message from="${item.from}">\n${text}\n</yaco-message>`
    const last = records.at(-1)
    if (last?.offset === offset) last.text += `\n${mark}`
    else records.push({ offset, text: mark })
  }
  return records
}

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
 *  Codex does not log a slash command, so any later event settles one, unless it
 *  waits behind a turn that writes records of its own. */
export function unsettled(sent: SentMessage[], page: ChatPage): SentMessage[] {
  let floor = 0
  /** Messages before this index are settled by a record of several. */
  let joined = 0
  const uncovered = sent.findIndex(message => !isCovered(message, page))
  const records = sent.length > 0 ? typedRecords(page.items).map(({ offset, text }) => ({ offset, key: contentKey(text) })) : []
  const recordOf = (text: string, after: number) => {
    const key = contentKey(text)
    return records.find(record => record.offset >= after && record.key === key)
  }

  const open = sent.flatMap((message, i) => {
    if (i < joined) return []
    const sending = message.state === 'sending'
    if (message.logId !== null && message.logId !== page.logId) return sending ? [message] : []
    if (message.seen || (uncovered !== -1 && i >= uncovered)) return [message]
    const after = Math.max(message.after, floor)
    const text = asLogged(message)
    const match = recordOf(text, after)
    if (match) {
      floor = match.offset + 1
      return sending ? [{ ...message, seen: true as const }] : []
    }
    for (let end = i + 1, row = text; !sending && end < sent.length && sent[end]!.state !== 'sending'; end++) {
      row += ` ${asLogged(sent[end]!)}`
      const record = recordOf(row, Math.max(sent[end]!.after, floor))
      if (!record) continue
      floor = record.offset + 1
      joined = end + 1
      return []
    }
    const waits = message.queued && message.state === 'pending'
    if (isCommand(message) && !sending && !waits && page.items.some(item => isEvent(item) && offsetOf(item) >= after)) return []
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
  preview: LiveText | null
  /** After a jump: from this offset on all rows have their real height. One that the jump
   *  passed would get it only when the user comes near, and move the text that they read. */
  laidFrom?: number
}

/** The items to draw: all, or those before the `end` of a freeze. */
export function visibleItems(items: ChatItem[], end: number | undefined): ChatItem[] {
  // Cut first: a branch that is left after the freeze stays in what the user reads.
  return liveItems(end === undefined ? items : items.filter(item => offsetOf(item) < end))
}

/** What to draw below the items, and whether the freeze hides something newer. */
export function visibleTail(page: ChatPage, sent: SentMessage[], preview: LiveText | null, frozen: FrozenTail | null): {
  sent: SentMessage[]; preview: LiveText | null; hasNew: boolean
} {
  if (!frozen) return { sent, preview, hasNew: false }
  const logged = page.items.some(item => item.kind !== 'branch' && item.kind !== 'subagent_state' && offsetOf(item) >= frozen.end)
  const written = preview !== null && preview.text !== frozen.preview?.text
  const sentSince = sent.some(({ id }) => !frozen.sent.some(held => held.id === id))
  return { sent: frozen.sent, preview: frozen.preview, hasNew: logged || written || sentSince }
}
