// The line "New": above the first row that came while the user was away or read further up. It stays
// until the next message of the user.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { chatOwner, getChatSession, updateChatSession, useChatSession, type NewsMark } from './sessionStore'
import { useDocumentVisible } from './useChatTranscript'
import { isUserPrompt } from './promptNav'
import { isAside, type ChatBlock, type Transcript } from './transcript'

const offsetIn = (key: string) => Number.parseInt(key, 10)

function timeOf(block: ChatBlock): string | null {
  if (block.kind === 'message') return block.item.ts
  if (block.kind === 'subagents') return block.items[0]!.ts
  const [step] = block.steps
  return 'tool' in step! ? step.tool.ts : step!.thought.ts
}

/** What comes later than `until` came under the eyes of the user. */
function isNew(block: ChatBlock, { end, until }: Pick<NewsMark, 'end' | 'until'>): boolean {
  const ts = timeOf(block)
  return offsetIn(block.key) >= end && ts !== null && Date.parse(ts) <= until && !(block.kind === 'message' && (isUserPrompt(block.item) || isAside(block.item)))
}

export function firstNew(blocks: ChatBlock[], start: number, news: Omit<NewsMark, 'logId'>): string | null {
  if (start > news.end) return null
  return blocks.find(block => isNew(block, news))?.key ?? news.before
}

const answerText = (block: ChatBlock): string | null => (block.kind === 'message' && block.item.kind === 'assistant' ? block.item.text : null)

/** The user who saw only the first words has not read the answer. */
const isMostOf = (start: string, text: string | null): boolean => text !== null && text.startsWith(start) && start.length * 2 >= text.length

function newAnswers(blocks: ChatBlock[], news: NewsMark): ReadonlySet<string> {
  return new Set(blocks.filter(block => answerText(block) !== null && isNew(block, news)).map(({ key }) => key))
}

export function useNewRows(handle: string, page: Transcript, blocks: ChatBlock[], heldAt: number | undefined, visible: boolean, live: string | undefined): {
  /** The key of the row below the line. */
  line: string | null
  /** The keys of those that came while the user was away. */
  answers: ReadonlySet<string>
  /** The key of the answer whose live text, or most of it, was on the screen when the user left. */
  seen: string | undefined
  /** The user goes on from what was held at `end`. */
  mark: (end: number) => NewsMark
} {
  const { logId, start } = page
  const { news, leftAt } = useChatSession(handle)
  const line = useMemo(() => (news?.logId === logId ? firstNew(blocks, start, news) : null), [news, logId, start, blocks])
  const answers = useMemo(() => (news?.logId === logId ? newAnswers(blocks, news) : new Set<string>()), [news, logId, blocks])
  const sawLive = leftAt?.sawLive
  const seen = useMemo(() => (sawLive ? blocks.findLast(block => isMostOf(sawLive, answerText(block)))?.key : undefined), [sawLive, blocks])
  const isSeen = useDocumentVisible() && visible
  const now = useRef({ line, end: heldAt ?? page.end, sawLive: live?.trim() })
  // A hidden page has no live text any more, and one that comes back can wait for it.
  useLayoutEffect(() => { now.current = { line, end: heldAt ?? page.end, sawLive: live?.trim() || now.current.sawLive } })

  const mark = useCallback((end: number): NewsMark => {
    const news = { logId, end, until: Date.now(), before: now.current.line }
    updateChatSession(handle, () => ({ news }))
    return news
  }, [handle, logId])

  useEffect(() => {
    if (!isSeen) return
    const owner = chatOwner(handle)
    const { leftAt } = getChatSession(handle)
    if (leftAt?.logId === logId) mark(leftAt.end)
    return () => updateChatSession(owner.name, ({ leftAt }) => ({ leftAt: { logId, end: now.current.end, sawLive: now.current.sawLive ?? leftAt?.sawLive } }))
  }, [handle, logId, isSeen, mark])
  return { line, answers, seen, mark }
}
