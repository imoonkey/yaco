import type { LiveText } from './live'
import { formatTokens } from './tokens'

export type ToolAction = 'run' | 'edit' | 'read' | 'other'

/** `key` is `<byte offset of the log record>:<n>`, the same in every read. All from the offset
 * `leaves` up to the item is a branch that was left. `folder` is relative to the folder of the
 * session: absent for that one, null when nobody knows. */
export type ChatItem = { key: string; ts: string | null; leaves?: number; folder?: string | null } & (
  /** `images`: how many pictures of it the server has. */
  | { kind: 'user'; text: string; images?: number }
  | { kind: 'recap'; text: string }
  /** `isError`: the provider stopped the turn. `finished`: it says only that the subagent with this
   * `callId` is done. */
  | { kind: 'notice'; text: string; isError?: true; finished?: string }
  | { kind: 'agent'; from: string; text: string }
  /** `asks`: the call of a dialog with these questions. */
  | { kind: 'assistant'; text: string; questions?: AskedQuestion[]; callId?: string; asks?: string; isPlan?: true }
  /** `answers`: the `callId` of the questions that this reply in the terminal ends. */
  | { kind: 'info'; text: string; answers?: string[] }
  | { kind: 'thought'; text: string }
  /** What the calls before it showed the agent. */
  | { kind: 'pictures'; images: number }
  | { kind: 'interrupted' }
  | { kind: 'branch' }
  /** In tokens, for the notice of the compaction that comes after it. */
  | { kind: 'compact_sizes'; before: number; after: number }
  | { kind: 'subagent'; callId: string; name: string; role?: string; agentId?: string }
  /** A message that waited and is in the input box of the terminal again. It draws nothing. */
  | { kind: 'taken_back'; text: string }
  /** What it does from here on. It draws nothing: `subagents.ts` joins it to its row. */
  | { kind: 'subagent_state'; agentId: string; callId?: string; state: 'running' | 'done' | 'failed' | 'stopped'; durationMs?: number }
  /** `isPlain`: it has no line. */
  | { kind: 'turn_end'; durationMs: number; isPlain?: true }
  | { kind: 'tool'; callId: string; action: ToolAction; name: string; summary: string; isDescribed?: true; isBackground?: true; input: string; isCut?: true; path?: string }
  /** `images`: how many pictures of it the server has. */
  | { kind: 'tool_result'; callId: string; text: string; isCut?: true; images?: number; isError: boolean; diff?: Diff; exitCode?: number; durationMs?: number }
)
/** `options`: their list in Markdown. */
export interface AnsweredQuestion {
  title: string
  answer: string
  options: string
  /** As `ChatItem`: where the agent asked it. */
  folder?: string | null
}
export interface AskedQuestion {
  title: string
  options: string[]
}
/** The counts are of the whole change; the text can miss its middle. */
export interface Diff {
  text: string
  isCut?: true
  added: number
  removed: number
  /** Only of a change of several files. */
  files?: { path: string; added: number; removed: number }[]
}
type ItemOf<K extends ChatItem['kind']> = ChatItem & { kind: K }
type HiddenKind = 'branch' | 'subagent_state' | 'compact_sizes' | 'taken_back' | 'pictures'
type ToolItem = ItemOf<'tool'>
type ToolResultItem = ItemOf<'tool_result'>
export type ThoughtItem = ItemOf<'thought'>
export type SubagentItem = ItemOf<'subagent'>
export type MessageItem = Exclude<ChatItem, ToolItem | ToolResultItem | ThoughtItem | SubagentItem | ItemOf<HiddenKind>>

/** A byte range of one log; offsets of two logs do not compare. `logId` is null while the session
 * has no log. */
export interface ChatPage {
  logId: string | null
  items: ChatItem[]
  start: number
  end: number
  context: SessionContext
  subagent?: { name: string; role?: string; callId?: string }
}

export interface SessionContext {
  process?: string
  model?: string
  effort?: string | null
  /** Null after a compact, until the next answer. */
  tokens?: {
    used: number
    window: number | null
    left: number | null
  } | null
  mode?: { text: string; tone: 'bypass' | 'edits' | 'auto' | 'plan' | 'read' } | null
  place?: { path: string; branch: string | null } | null
  /** A compaction runs. */
  compacting?: boolean
  background?: { shell?: number; monitor?: number; agent?: number } | null
  running?: { kind: 'shell' | 'monitor' | 'agent'; description?: string; command?: string }[] | null
}

export const offsetOf = (item: ChatItem): number => Number.parseInt(item.key, 10)

const isHidden = (item: ChatItem): item is ItemOf<HiddenKind> =>
  item.kind === 'branch' || item.kind === 'subagent_state' || item.kind === 'compact_sizes' || item.kind === 'taken_back' || item.kind === 'pictures'

/** It says no more than the rows around it. */
export const isAside = (item: ChatItem): boolean => item.kind === 'turn_end' || (item.kind === 'notice' && item.finished !== undefined)

/** The other kinds answer nothing, so what was the last event before them still is. */
const isEvent = (item: ChatItem): boolean => item.kind !== 'info' && item.kind !== 'turn_end' && !isHidden(item)

export const isPrompt = (item: ChatItem | undefined): boolean => item?.kind === 'user' || item?.kind === 'agent'

export const lastEvent = (page: ChatPage): ChatItem | undefined => page.items.findLast(isEvent)

/** Codex tells no hook that a turn failed, so its status is late. */
export function hasFailed(page: ChatPage): boolean {
  const last = lastEvent(page)
  return page.items.at(-1)?.kind === 'turn_end' && last?.kind === 'notice' && last.isError === true
}

/** The newest message with questions that nothing answers yet. It outlives its turn, because the
 * agent takes a late answer too, but not a Stop. */
export function openQuestion(items: ChatItem[]): (Extract<ChatItem, { kind: 'assistant' }> & { questions: AskedQuestion[] }) | null {
  const last = items.findLast(item => item.kind === 'user' || item.kind === 'interrupted' || (item.kind === 'assistant' && item.questions))
  if (last?.kind !== 'assistant') return null
  const isAnswered = items.some(item => item.kind === 'info' && item.answers?.includes(last.callId!))
  return isAnswered ? null : { ...last, questions: last.questions! }
}

export function textAboveChoices({ text, questions }: { text: string; questions: AskedQuestion[] }): string {
  const [{ title, options }] = questions as [AskedQuestion]
  return text === [title, ...options.map(option => `- ${option}`)].join('\n') ? title : text
}

export const openTurnStart = (items: ChatItem[]): number => {
  const end = items.findLast(item => item.kind === 'interrupted' || item.kind === 'turn_end')
  return end ? offsetOf(end) : 0
}

export interface HeldInput {
  status: string
  logId: string | null
  end: number
  /** The box was possibly emptied since then. */
  unsure?: true
}

/** What a stopped turn still logs is no work on a new message: no message comes before it. */
export function isAnswered(page: ChatPage, held: HeldInput): boolean {
  if (page.logId !== held.logId) return true
  const asked = page.items.findIndex(item => isPrompt(item) && offsetOf(item) >= held.end)
  return asked !== -1 && page.items.slice(asked + 1).some(item => item.kind === 'assistant' || item.kind === 'tool' || item.kind === 'subagent')
}

/** `epoch` changes when a page replaces the others: view state of the old content means nothing
 * in the new. */
export interface Transcript extends ChatPage {
  epoch: number
}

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

/** `isDrawn`: the user sees what is held. */
export function mergeOlder(held: Transcript, page: ChatPage, isDrawn = true): Transcript | null {
  if (page.logId !== held.logId || page.end !== held.start) return null
  return { ...held, items: [...page.items, ...(isDrawn ? asDrawn(held.items, page.items) : held.items)], start: page.start }
}

/** What is above decides if the end of the first turn and the notice of a subagent are drawn. The rows
 * below the reader must stay the same when `above` comes in, so each keeps what was decided without it. */
function asDrawn(items: ChatItem[], above: ChatItem[]): ChatItem[] {
  const live = liveItems(items)
  const firstEnd = live.findIndex(({ kind }) => kind === 'turn_end')
  const end = live[firstEnd]
  const isPlain = end !== undefined && !toBlocks(live.slice(0, firstEnd + 1)).some(({ key }) => key === end.key)
  const started = new Set(above.flatMap(item => (item.kind === 'subagent' ? item.callId : [])))
  if (!isPlain && started.size === 0) return items
  return items.map((item) => {
    if (item.kind === 'notice' && item.finished !== undefined && started.has(item.finished)) return { ...item, finished: undefined }
    return isPlain && item === end && item.kind === 'turn_end' && !item.isPlain ? { ...item, isPlain: true } : item
  })
}

/** Yaco types them too. The notice of what one did follows it. */
const OWN_COMMAND = /^\/(model|rename)(\s|$)/
const ITS_NOTICE = /^(Kept model as|Set model to|Session renamed to:) /
const NOTHING_CHANGED = /^Kept model as /

/** Without what was taken back or rewound, and without the commands of the session itself. For drawing only: a left record still proves that a
 * sent message arrived. */
export function liveItems(items: ChatItem[]): ChatItem[] {
  const live: ChatItem[] = []
  for (const item of items) {
    const { kind, leaves } = item
    if (leaves !== undefined) while (live.length > 0 && offsetOf(live.at(-1)!) >= leaves) live.pop()
    const before = live.at(-1)
    if (kind === 'notice' && ITS_NOTICE.test(item.text) && before?.kind === 'user' && OWN_COMMAND.test(before.text)) {
      live.pop()
      if (NOTHING_CHANGED.test(item.text)) continue
    }
    if (kind !== 'branch') live.push(item)
  }
  return live
}

/** Only what the agent wrote says it: a result has no folder. */
export const lastFolder = (items: ChatItem[]): ChatItem['folder'] =>
  items.findLast(({ kind }) => kind === 'assistant' || kind === 'tool' || kind === 'subagent' || kind === 'thought')?.folder

export interface ToolCall {
  tool: ToolItem
  /** Absent while the call runs, and for good when the log has none. */
  result?: ToolResultItem
  /** What the agent saw up to this call, since the pictures before. */
  pictures?: ItemOf<'pictures'>[]
}

export type ToolStep = ToolCall | { thought: ThoughtItem }

export const callsOf = (steps: ToolStep[]): ToolCall[] => steps.filter(step => 'tool' in step)

export type ChatBlock =
  /** `isAnswer`: the last text before an end of the work. */
  /** `question`: this answer stands for the question too. */
  | { kind: 'message'; key: string; item: MessageItem; isOpenQuestion?: true; isAnswer?: true; question?: AnsweredQuestion }
  | { kind: 'tools'; key: string; steps: ToolStep[] }
  | { kind: 'subagents'; key: string; items: SubagentItem[] }

const MESSAGE_KINDS: Record<MessageItem['kind'], true> = {
  user: true, agent: true, assistant: true, notice: true, recap: true, info: true, interrupted: true, turn_end: true,
}

/** The tool refused the call before the user saw anything of it. */
const isInvalidCall = (result: ToolResultItem) => result.isError && result.text.startsWith('<tool_use_error>')

const TURN_END_MIN_MS = 10_000
const COMPACTED = 'Conversation compacted'

export const isCompaction = (item: ChatItem): item is ItemOf<'notice'> => item.kind === 'notice' && item.text === COMPACTED

const isWork = (block: ChatBlock): boolean =>
  block.kind === 'subagents' || (block.kind === 'tools' && callsOf(block.steps).length > 0)

export const isText = (block: ChatBlock): boolean => block.kind === 'message' && block.item.kind === 'assistant'

/** The agent waits for the user here. */
export const asks = (block: ChatBlock): boolean =>
  block.kind === 'message' && (block.question !== undefined
    || (block.item.kind === 'assistant' && (block.item.callId ?? block.item.asks ?? block.item.isPlan) !== undefined))

/** Where the answer of the turn that starts at `from` begins. Null when the turn did no work, so
 * that nothing parts the two. */
function answerStart(blocks: ChatBlock[], from: number): number | null {
  const turn = blocks.slice(from)
  const work = turn.findLastIndex(isWork)
  if (work === -1) return null
  const asked = turn.findLastIndex((block, i) => asks(block) && turn.slice(i + 1).some(isText))
  const answer = turn.findIndex((block, i) => i > Math.max(work, asked) && isText(block))
  return from + (answer === -1 ? turn.length : answer)
}

const ARROW = ' → '

/** The questions of a dialog by the keys of their answers. Null when they do not cover its text: a
 * refusal names no question, and one can stay without an answer. */
export function answeredQuestions(items: ChatItem[], { asks, text, folder }: Pick<ItemOf<'assistant'>, 'asks' | 'text' | 'folder'>): Map<string, AnsweredQuestion> | null {
  const answers = items.filter(item => item.kind === 'info' && item.answers?.includes(asks!)) as ItemOf<'info'>[]
  const found: (AnsweredQuestion & { key: string; from: number })[] = []
  let end = 0
  for (const { key, text: said } of answers) {
    const placeOf = (title: string) => (end === 0 ? (text.startsWith(`${title}\n\n`) ? 0 : -1) : text.indexOf(`\n\n${title}\n\n`, end))
    const arrow = [...said.matchAll(new RegExp(ARROW, 'g'))].map(({ index }) => index).find(at => placeOf(said.slice(0, at)) !== -1)
    if (arrow === undefined) return null
    const title = said.slice(0, arrow)
    const from = placeOf(title)
    end = from + (from && 2) + title.length
    found.push({ key, title, answer: said.slice(arrow + ARROW.length), options: '', from, ...(folder !== undefined && { folder }) })
  }
  if (found.length === 0) return null
  for (const [i, question] of found.entries()) {
    const start = question.from + (question.from && 2) + question.title.length
    question.options = text.slice(start, found[i + 1]?.from).trim()
    if (/\n\n1\) /.test(question.options)) return null // Another question is in it.
  }
  return new Map(found.map(({ key, from: _, ...question }) => [key, question]))
}

/** `logged`: all items, also those after a list that is held. Only they say if a question is open. */
export function toBlocks(items: ChatItem[], logged: ChatItem[] = items): ChatBlock[] {
  const results = new Map<string, ToolResultItem>()
  for (const item of items) if (item.kind === 'tool_result') results.set(item.callId, item)

  const blocks: ChatBlock[] = []
  const subagents = new Set<string>()
  const answered = new Map<string, AnsweredQuestion>()
  let turnFrom = 0
  let sizes = ''
  for (const item of items) {
    if (item.kind === 'compact_sizes') sizes = ` · ${formatTokens(item.before)} → ${formatTokens(item.after)} tokens`
    if (item.kind === 'pictures') {
      // The agent can write while the script goes on.
      const call = blocks.slice(turnFrom).flatMap(block => (block.kind === 'tools' ? callsOf(block.steps) : [])).at(-1)
      if (call) call.pictures = [...call.pictures ?? [], item]
    }
    if (item.kind === 'tool_result' || isHidden(item)) continue
    if (item.kind === 'turn_end') {
      const answer = blocks.findLastIndex((block, i) => i >= turnFrom && isText(block))
      if (answer !== -1) blocks[answer] = { ...blocks[answer]!, isAnswer: true } as ChatBlock
      const at = item.isPlain || item.durationMs < TURN_END_MIN_MS ? null : answerStart(blocks, turnFrom)
      if (at !== null) blocks.splice(at, 0, { kind: 'message', key: item.key, item })
      turnFrom = blocks.length
      continue
    }
    if (item.kind === 'notice' && item.finished !== undefined && subagents.has(item.finished)) continue
    if (item.kind === 'assistant' && item.asks !== undefined) {
      const result = logged.find((other): other is ToolResultItem => other.kind === 'tool_result' && other.callId === item.asks)
      const questions = result && answeredQuestions(items, item)
      if (questions) for (const [key, question] of questions) answered.set(key, question)
      else if (!result || !isInvalidCall(result)) blocks.push({ kind: 'message', key: item.key, item, ...(!result && { isOpenQuestion: true }) })
      continue
    }
    if (item.kind === 'subagent') {
      subagents.add(item.callId)
      const last = blocks.at(-1)
      if (last?.kind === 'subagents') last.items.push(item)
      else blocks.push({ kind: 'subagents', key: item.key, items: [item] })
      continue
    }
    if (item.kind !== 'tool' && item.kind !== 'thought') {
      if (item.kind === 'interrupted') turnFrom = blocks.length + 1
      // A server that is newer than this page can send a kind that it does not know.
      if (!(item.kind in MESSAGE_KINDS)) continue
      const isCompacted = isCompaction(item)
      blocks.push({ kind: 'message', key: item.key, item: isCompacted ? { ...item, text: COMPACTED + sizes } : item, ...(answered.has(item.key) && { question: answered.get(item.key)! }) })
      if (isCompacted) sizes = ''
      continue
    }
    const step: ToolStep = item.kind === 'thought' ? { thought: item } : { tool: item, result: results.get(item.callId) }
    const last = blocks.at(-1)
    if (last?.kind === 'tools') last.steps.push(step)
    else blocks.push({ kind: 'tools', key: item.key, steps: [step] })
  }
  return blocks
}

type Doing = ToolAction | 'start'

const doingOf = ({ tool }: ToolCall): Doing => (tool.isBackground ? 'start' : tool.action)

const ACTION_TEXT: Record<Doing, { done: string; running: string; noun: string }> = {
  run: { done: 'ran', running: 'running', noun: 'command' },
  start: { done: 'started', running: 'starting', noun: 'command' },
  edit: { done: 'made', running: 'making', noun: 'edit' },
  read: { done: 'looked up', running: 'looking up', noun: 'item' },
  other: { done: 'used', running: 'using', noun: 'tool' },
}

/** The exit code of a command. An error text of another call can start as if it had one. */
export const exitCodeOf = ({ tool, result }: ToolCall): number | undefined => (tool.action === 'run' ? result?.exitCode : undefined)

/** `done`: the log proves that the call was carried out. Another failed one without an exit code can
 * have been declined. */
function stateOf(call: ToolCall, running: ReadonlySet<string>): 'done' | 'running' | 'tried' | 'requested' {
  if (!call.result) return running.has(call.tool.callId) ? 'running' : 'requested'
  if (isInvalidCall(call.result)) return 'tried'
  return !call.result.isError || exitCodeOf(call) !== undefined ? 'done' : 'requested'
}

/** Empty when the description says it all. */
function callLabel(call: ToolCall, running: ReadonlySet<string>): string {
  const { action, isDescribed, name } = call.tool
  const doing = doingOf(call)
  const state = stateOf(call, running)
  if (!isDescribed && action !== 'other') return countLabel([call], running)
  const verb = state === 'requested' || state === 'tried' ? state : ACTION_TEXT[doing][state]
  if (isDescribed) return state === 'done' && doing === 'run' ? '' : verb
  return `${verb} ${name}`
}

export function toolGroupLabel(steps: ToolStep[], running: ReadonlySet<string>): string {
  const calls = callsOf(steps)
  if (calls.length === 0) return 'Thought'
  const label = steps.length === 1 ? callLabel(calls[0]!, running) : countLabel(calls, running)
  return label.charAt(0).toUpperCase() + label.slice(1)
}

function countLabel(calls: ToolCall[], running: ReadonlySet<string>): string {
  // The row ends with what the last call did, so its count comes last. A try is before the retry that worked.
  const actions = [...new Set(calls.toReversed().map(doingOf))].toReversed()
  const parts = (['tried', 'done', 'running', 'requested'] as const).flatMap(state => actions.flatMap((action) => {
    const n = calls.filter(call => doingOf(call) === action && stateOf(call, running) === state).length
    return n > 0 ? [{ state, action, n }] : []
  })).map(({ state, action, n }, i, all) => {
    const { noun, ...verbs } = ACTION_TEXT[action]
    const verb = state === 'requested' || state === 'tried' ? state : verbs[state]
    return state === 'running' && all[i - 1]?.action === action ? `${verb} ${n}` : `${verb} ${n} ${noun}${n === 1 ? '' : 's'}`
  })
  return parts.join(', ')
}

export interface SentMessage {
  id: number
  text: string
  images?: string[]
  state: 'sending' | 'pending' | 'unconfirmed'
  queued: boolean
  /** Its request has not begun: it waits for a denial. */
  waits?: true
  /** Edit takes it back. The log can say so before the text is in the draft. */
  returns?: true
  logId: string | null
  after: number
  /** The log shows this text although the request is still out. Another client can
   *  have sent the same, so only the answer to the request settles the message. */
  seen?: true
}

export const isCovered = (message: SentMessage, page: ChatPage): boolean =>
  message.state === 'unconfirmed'
  || (message.logId !== null && message.logId !== page.logId)
  || message.after >= page.start

/** A path is no command. With an image it is a message: only its own record settles it. */
export const isCommand = ({ text, images }: SentMessage): boolean => /^\/[\w:.-]+(\s|$)/.test(text) && !images?.length

export const IMAGE_MARK = /(\[Image #\d+\])/
/** The marks at the end say no more than the pictures beside them. */
export const withoutLastMarks = (text: string) => text.replace(/(\s*\[(Image #\d+|image)\])+\s*$/, '')
export const withoutImages = (text: string) => text.replace(new RegExp(IMAGE_MARK, 'g'), '').trim()

/** Of the TUI, or of its shell. A path is no command. */
export const isCommandText = (text: string): boolean => /^(!|\/[\w:.-]+(\s|$))/.test(text)

/** The log of Claude has `! ls` for `!ls`. */
const contentKey = (text: string): string =>
  `${text.split(IMAGE_MARK).length} ${withoutImages(text).replace(/\s+/g, ' ').replace(/^! /, '!')}`

/** The answers to a command that have no record of the command itself: a name that Claude does not
 * know, and a shell command in Codex. */
function answersCommand(item: ChatItem, text: string): boolean {
  if (item.kind === 'info') return /^Unknown command: (\/[^\s.]+)/.exec(item.text)?.[1] === text.split(/\s/)[0]
  return item.kind === 'tool' && item.action === 'run' && text.startsWith('!') && [item.input, item.summary].some(run => run.trim() === text.slice(1).trim())
}

/** The user can paste marks of agents into the composer, and each mark of a record is an item. */
function typedRecords(items: ChatItem[]): { offset: number; text: string }[] {
  const records: { offset: number; text: string }[] = []
  for (const item of items) {
    const offset = offsetOf(item)
    if (item.kind === 'user') records.push({ offset, text: item.text })
    if (item.kind !== 'agent') continue
    // A tag in the text has one backslash more in the log.
    const text = item.text.replace(/<(\\*\/?yaco-message\b)/g, '<\\$1')
    const mark = `<yaco-message from="${item.from}">\n${text}\n</yaco-message>`
    const last = records.at(-1)
    if (last?.offset === offset) last.text += `\n${mark}`
    else records.push({ offset, text: mark })
  }
  return records
}

const asLogged = ({ text, images = [] }: SentMessage): string => text + ' [Image #0]'.repeat(images.length)

/** The sent messages that `page` does not show. Each record settles one, or several when Codex
 * joined what waited during a `/compact`. Those after an uncovered message wait too: they could
 * take its record. -> See: doc/main/app/ui/chat-view.md */
export function unsettled(sent: SentMessage[], page: ChatPage): SentMessage[] {
  if (sent.length === 0) return sent
  let floor = 0
  let joined = 0
  const uncovered = sent.findIndex(message => !isCovered(message, page))
  const sentAt = Math.min(...sent.map(({ after }) => after)) // A page can hold thousands of records before it.
  const records = typedRecords(page.items.filter(item => offsetOf(item) >= sentAt)).map(({ offset, text }) => ({ offset, key: contentKey(text) }))
  const recordOf = (text: string, after: number) => {
    const key = contentKey(text)
    return records.find(record => record.offset >= after && record.key === key)
  }

  const open = sent.flatMap((message, i) => {
    if (i < joined) return []
    if (message.waits || message.returns) return [message]
    const sending = message.state === 'sending'
    if (message.logId !== null && message.logId !== page.logId) return sending ? [message] : []
    if (!sending && wentBack(message, page)) return []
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
    const answer = !sending && isCommandText(message.text) && page.items.find(item => offsetOf(item) >= after && answersCommand(item, message.text))
    if (answer) {
      floor = offsetOf(answer) + 1
      return []
    }
    if (isCommand(message) && !sending && !waits && page.items.some(item => isEvent(item) && offsetOf(item) >= after)) return []
    return [after === message.after && message.logId === page.logId ? message : { ...message, after, logId: page.logId }]
  })
  return open.length === sent.length && open.every((message, i) => message === sent[i]) ? sent : open
}

const wentBack = (message: SentMessage, page: ChatPage): boolean =>
  page.items.some(item => item.kind === 'taken_back' && offsetOf(item) >= message.after && contentKey(item.text) === contentKey(message.text))

/** The scroller is anchored at the bottom, so anything added there would move the text that the
 * user reads. */
export interface FrozenTail {
  end: number
  sent: SentMessage[]
  preview: LiveText | null
  /** From this offset on all rows have their real height: one that a jump passed would get it
   * later and move the text. */
  laidFrom?: number
  /** The list stopped by itself at the start of a long answer. The rest comes in at the bottom as the
   * user reads down to it. */
  atAnswer?: true
  /** The calls of the subagents that ran at that time. Their turns are not folded further. */
  working?: ReadonlySet<string>
  /** Absent: `NEWEST`. */
  span?: Span
}

/** The blocks that are drawn: from `from` to `to` blocks before the end of the list. Older pages
 * that come in change neither. */
export interface Span { from: number; to: number }

/** The answer that is written now is the last row, and has no block yet. */
export const LIVE_ANSWER = 'live'

/** Where a reading place is in the log. A live text comes there after what was held. */
export const offsetOfPlace = (key: string, end: number): number => (key === LIVE_ANSWER ? end : Number.parseInt(key, 10))

/** The log has taken over a live text that was held at `end`: it is the first answer from there on. */
export const loggedAnswer = (blocks: ChatBlock[], end: number): string | undefined =>
  blocks.find(block => block.kind === 'message' && block.item.kind === 'assistant' && !block.isOpenQuestion && Number.parseInt(block.key, 10) >= end)?.key

/** Drawn in one frame while the user scrolls. */
export const SPAN_STEP = 100
/** A jump waits for all of them. */
const AROUND = { above: 50, below: 100 }
export const NEWEST: Span = { from: 200, to: 0 }

export const blocksIn = <Row>(blocks: Row[], { from, to }: Span): Row[] =>
  blocks.slice(Math.max(0, blocks.length - from), Math.max(0, blocks.length - to))

/** Null when no block has the key, also not inside a fold. A fold that is gone is where the row
 * below it is. */
export function spanAround(rows: { key: string; blocks?: ChatBlock[] }[], place: string): Span | null {
  const find = (key: string) => rows.findIndex(row => row.key === key || row.blocks?.some(block => block.key === key))
  const own = find(place)
  const at = own === -1 ? find(place.replace(/ fold$/, '')) : own
  const below = rows.length - at
  return at === -1 ? null : { from: below + AROUND.above, to: Math.max(0, below - AROUND.below) }
}

export function visibleItems(items: ChatItem[], end: number | undefined): ChatItem[] {
  // Cut first: a branch that is left after the freeze stays in what the user reads.
  return liveItems(end === undefined ? items : items.filter(item => offsetOf(item) < end))
}

export function visibleTail(page: ChatPage, sent: SentMessage[], preview: LiveText | null, frozen: FrozenTail | null): {
  sent: SentMessage[]; preview: LiveText | null; hasNew: boolean
} {
  if (!frozen) return { sent, preview, hasNew: false }
  const logged = liveItems(page.items).some(item => !isHidden(item) && !isAside(item) && offsetOf(item) >= frozen.end)
  const written = preview !== null && preview.text !== frozen.preview?.text
  const sentSince = sent.some(({ id }) => !frozen.sent.some(held => held.id === id))
  const kept = frozen.sent.filter(held => sent.some(({ id }) => id === held.id) || !wentBack(held, page))
  return { sent: kept, preview: frozen.preview, hasNew: logged || written || sentSince }
}
