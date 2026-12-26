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

function newAnswers(blocks: ChatBlock[], news: NewsMark): ReadonlySet<string> {
  const answers = blocks.filter(block => block.kind === 'message' && block.item.kind === 'assistant' && isNew(block, news))
  return new Set(answers.slice(news.sawLive ? 1 : 0).map(({ key }) => key))
}

export function useNewRows(handle: string, page: Transcript, blocks: ChatBlock[], heldAt: number | undefined, visible: boolean, isLive: boolean): {
  /** The key of the row below the line. */
  line: string | null
  /** The keys of those that came while the user was away. */
  answers: ReadonlySet<string>
  /** The user goes on from what was held at `end`. */
  mark: (end: number) => NewsMark
} {
  const { logId, start } = page
  const { news } = useChatSession(handle)
  const line = useMemo(() => (news?.logId === logId ? firstNew(blocks, start, news) : null), [news, logId, start, blocks])
  const answers = useMemo(() => (news?.logId === logId ? newAnswers(blocks, news) : new Set<string>()), [news, logId, blocks])
  const isSeen = useDocumentVisible() && visible
  const now = useRef({ line, end: heldAt ?? page.end, sawLive: isLive })
  // A hidden page has no live text any more.
  useLayoutEffect(() => { now.current = { line, end: heldAt ?? page.end, sawLive: isSeen ? isLive : now.current.sawLive } })

  const mark = useCallback((end: number, sawLive = false): NewsMark => {
    const news = { logId, end, until: Date.now(), before: now.current.line, sawLive }
    updateChatSession(handle, () => ({ news }))
    return news
  }, [handle, logId])

  useEffect(() => {
    if (!isSeen) return
    const owner = chatOwner(handle)
    const { leftAt } = getChatSession(handle)
    if (leftAt?.logId === logId) mark(leftAt.end, leftAt.sawLive)
    return () => updateChatSession(owner.name, () => ({ leftAt: { logId, end: now.current.end, sawLive: now.current.sawLive } }))
  }, [handle, logId, isSeen, mark])
  return { line, answers, mark }
}
