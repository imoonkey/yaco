import { liveItems, type ChatItem } from './transcript'

/** Case and the length of a space do not count. Null for no words. */
export function finder(query: string): RegExp | null {
  const words = query.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return null
  return new RegExp(words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'gi')
}

const withoutMarks = (text: string) => text.replace(/[*`]/g, '')

/** About what the screen shows of Markdown: the words of a link, and no marks of bold and code. */
const shownOf = (markdown: string) => withoutMarks(
  markdown.replace(/(```[\s\S]*?```|`[^`]*`)|\[([^\]]*)\]\([^)]*\)/g, (_, code?: string, words?: string) => code ?? words ?? ''))

/** The keys of the messages that have it, oldest first. Only answers are drawn as Markdown. */
export function findMessages(items: ChatItem[], query: string): string[] {
  const [asTyped, shown] = [finder(query), finder(withoutMarks(query))]
  return liveItems(items).flatMap((item) => {
    const isFound = item.kind === 'assistant' ? shown && shownOf(item.text).search(shown) !== -1
      : (item.kind === 'user' || item.kind === 'agent') && asTyped && item.text.search(asTyped) !== -1
    return isFound ? item.key : []
  })
}

/** Where it is in what `root` shows, also over the ends of bold text and links. */
export function rangesIn(root: Element, query: string): Range[] {
  const pattern = finder(root.querySelector('.chat-markdown') ? withoutMarks(query) : query)
  if (!pattern) return []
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
  return [...text.matchAll(pattern)].map(({ index, 0: found }) => {
    const range = document.createRange()
    range.setStart(...pointAt(index))
    const [last, offset] = pointAt(index + found.length - 1)
    range.setEnd(last, offset + 1)
    return range
  })
}
