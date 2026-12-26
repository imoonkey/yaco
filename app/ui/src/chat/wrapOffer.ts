// The button that wraps a code block is there only when a line does not fit. One observer for all
// blocks: it reads the widths of all before it writes, so that many of them cost one layout.
const overflows = ({ scrollWidth, clientWidth }: Element): boolean => scrollWidth > clientWidth

let observer: ResizeObserver | undefined

function offer(entries: { target: Element }[]): void {
  const found = entries.map(({ target }) => ({ target, isWide: target.parentElement!.hasAttribute('data-wrapped') || overflows(target) }))
  for (const { target, isWide } of found) target.parentElement!.querySelector<HTMLElement>('[data-wrap]')!.hidden = !isWide
}

/** Gives the cleanup. */
export function offerWraps(root: HTMLElement): (() => void) | undefined {
  const blocks = [...root.querySelectorAll('.chat-code > pre')]
  if (blocks.length === 0) return
  const own = (observer ??= new ResizeObserver(offer))
  for (const block of blocks) own.observe(block)
  return () => { for (const block of blocks) own.unobserve(block) }
}
