import { answeredQuestions, liveItems, type ChatItem } from './transcript'

/** Case and the length of a space do not count. Null for no words. */
function finder(query: string): RegExp | null {
  const words = query.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return null
  return new RegExp(words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'gi')
}

const CODE_OR_MARK = /(?:```|~~~).*\n([\s\S]*?)(?:```|~~~)|`([^`]*)`|\[([^\]]*)\]\([^)]*\)|\*/g

/** About what the screen shows of Markdown: code as it is, the words of a link, and no marks of bold. */
const shownOf = (markdown: string) => markdown.replace(CODE_OR_MARK, (_, block?: string, code?: string, words?: string) => block ?? code ?? words ?? '')

/** As it is typed, for code, and without the marks, for a query that is copied from Markdown. */
const findersOf = (query: string): RegExp[] => [query, query.replace(/[*`]/g, '')].flatMap(text => finder(text) ?? [])

/** The keys of the messages that have it, oldest first. Only answers are drawn as Markdown. The query
 * without its marks counts only when no message has it as it is typed, which needs the whole chat. */
export function findMessages(items: ChatItem[], query: string, isWhole = true): string[] {
  const [asTyped, plain] = findersOf(query)
  if (!asTyped) return []
  const live = liveItems(items)
  const folded = new Set(live.flatMap(item => (item.kind === 'assistant' && item.asks !== undefined && answeredQuestions(live, item) ? [item.key] : [])))
  const texts = live.flatMap(item => (
    folded.has(item.key) ? []
    : item.kind === 'info' && item.answers ? { key: item.key, isDrawn: false, text: item.text }
    : item.kind === 'assistant' ? { key: item.key, isDrawn: true, text: shownOf(item.text) }
    : item.kind === 'user' || item.kind === 'agent' ? { key: item.key, isDrawn: false, text: item.text } : []
  ))
  const typed = texts.filter(({ text }) => text.search(asTyped) !== -1)
  const found = typed.length > 0 || !plain || !isWhole ? typed : texts.filter(({ isDrawn, text }) => isDrawn && text.search(plain) !== -1)
  return found.map(({ key }) => key)
}

/** Where it is in what `root` shows, also over the ends of bold text and links. */
export function rangesIn(root: Element, query: string): Range[] {
  const nodes: { node: Text; from: number }[] = []
  let text = ''
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    nodes.push({ node, from: text.length })
    text += node.data
  }
  const pointAt = (offset: number) => {
    const { node, from } = nodes.findLast(({ from }) => from <= offset)!
    return [node, offset - from] as const
  }
  const found = findersOf(query).map(pattern => [...text.matchAll(pattern)]).find(matches => matches.length > 0) ?? []
  return found.map(({ index, 0: words }) => {
    const range = document.createRange()
    range.setStart(...pointAt(index))
    const [last, offset] = pointAt(index + words.length - 1)
    range.setEnd(last, offset + 1)
    return range
  })
}
