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
export function firstNew(blocks: ChatBlock[], start: number, { end, until, before }: Omit<NewsMark, 'logId'>): string | null {
  if (start > end) return null
  const isNew = (block: ChatBlock) => {
    const ts = timeOf(block)
    return offsetIn(block.key) >= end && ts !== null && Date.parse(ts) <= until && !(block.kind === 'message' && (isUserPrompt(block.item) || isAside(block.item)))
  }
  return blocks.find(isNew)?.key ?? before
}

export function useNewRows(handle: string, page: Transcript, blocks: ChatBlock[], heldAt: number | undefined, visible: boolean): {
  /** The key of the row below the line. */
  line: string | null
  /** The user goes on from what was held at `end`. */
  mark: (end: number) => NewsMark
} {
  const { logId, start } = page
  const { news } = useChatSession(handle)
  const line = useMemo(() => (news?.logId === logId ? firstNew(blocks, start, news) : null), [news, logId, start, blocks])
  const now = useRef({ line, end: heldAt ?? page.end })
  useLayoutEffect(() => { now.current = { line, end: heldAt ?? page.end } })

  const mark = useCallback((end: number): NewsMark => {
    const news = { logId, end, until: Date.now(), before: now.current.line }
    updateChatSession(handle, () => ({ news }))
    return news
  }, [handle, logId])

  const isSeen = useDocumentVisible() && visible
  useEffect(() => {
    if (!isSeen) return
    const owner = chatOwner(handle)
    const { leftAt } = getChatSession(handle)
    if (leftAt?.logId === logId) mark(leftAt.end)
    return () => updateChatSession(owner.name, () => ({ leftAt: { logId, end: now.current.end } }))
  }, [handle, logId, isSeen, mark])
  return { line, mark }
}
