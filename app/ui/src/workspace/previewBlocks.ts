// The page of a Markdown preview, block by block. A block that did not change stays the same
// element, so an agent that writes takes no selection, no loaded image and no reading place away.

export type Block = { key: string; node: ChildNode }

const keyOf = (node: ChildNode): string => (node instanceof Element ? node.innerHTML : node.textContent ?? '')

/** For each new block the old one with the same content. Of several equal ones it is certain only
 * with an equal number of them and the same neighbors. */
function pairs(old: Block[], next: Block[]): (Block | undefined)[] {
  const placesOf = (blocks: Block[]) => {
    const places = new Map<string, number[]>()
    blocks.forEach(({ key }, i) => {
      const same = places.get(key)
      if (same) same.push(i)
      else places.set(key, [i])
    })
    return places
  }
  const found = new Array<Block | undefined>(next.length)
  const before = placesOf(old)
  for (const [key, now] of placesOf(next)) {
    const then = before.get(key)
    if (then?.length !== now.length) continue
    now.forEach((i, nth) => {
      const from = then[nth]!
      const isSame = now.length === 1 || (old[from - 1]?.key === next[i - 1]?.key && old[from + 1]?.key === next[i + 1]?.key)
      if (isSame) found[i] = old[from]
    })
  }
  return found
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
