// The page of a Markdown preview, block by block. A block that did not change stays the same
// element, so an agent that writes takes no selection, no loaded image and no reading place away.

export type Block = { key: string; node: ChildNode }

const keyOf = (node: ChildNode): string => (node instanceof Element ? node.innerHTML : node.textContent ?? '')

/** For each new block the old one with the same content. With another number of equal blocks it is not
 * certain which one is new, so none of them is kept. */
function pairs(old: Block[], next: Block[]): (Block | undefined)[] {
  const byKey = (blocks: Block[]) => {
    const groups = new Map<string, Block[]>()
    for (const block of blocks) {
      const group = groups.get(block.key)
      if (group) group.push(block)
      else groups.set(block.key, [block])
    }
    return groups
  }
  const [oldOf, nextOf] = [byKey(old), byKey(next)]
  return next.map((block) => {
    const [before, now] = [oldOf.get(block.key), nextOf.get(block.key)!]
    return before?.length === now.length ? before[now.indexOf(block)] : undefined
  })
}

/** Shows `html` in `body`. `prepare` gets each new element before it is in the page. */
export function showBlocks(body: HTMLElement, old: Block[], html: string, prepare: (el: Element) => void): Block[] {
  const template = document.createElement('template')
  template.innerHTML = html
  const next = [...template.content.childNodes].map(node => ({ key: keyOf(node), node }))
  const kept = pairs(old, next)
  const stays = new Set(kept)
  for (const block of old) if (!stays.has(block)) block.node.remove()

  let at = body.firstChild
  return next.map((block, i) => {
    const node = kept[i]?.node ?? block.node
    if (node !== block.node && node instanceof Element && block.node instanceof Element) {
      for (const { name, value } of block.node.attributes) node.setAttribute(name, value) // Its lines.
    } else if (node instanceof Element) prepare(node)
    if (node === at) at = node.nextSibling
    else body.insertBefore(node, at)
    return { key: block.key, node }
  })
}

/** Runs `change` and keeps the first block on screen that is still there at its place. At the very
 * top there is no place to keep: what is new shows. */
export function keepingPlace(scroller: HTMLElement, blocks: Block[], change: () => void): void {
  const { top } = scroller.getBoundingClientRect()
  const places = scroller.scrollTop <= 0 ? [] : blocks.flatMap(({ node }) => {
    if (!(node instanceof HTMLElement)) return []
    const rect = node.getBoundingClientRect()
    return rect.bottom > top ? [{ node, y: rect.top }] : []
  })
  change()
  const place = places.find(({ node }) => node.isConnected)
  if (place) scroller.scrollTop += place.node.getBoundingClientRect().top - place.y
}
