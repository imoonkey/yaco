/** Decides which attention items become a push, and for which devices.
 *
 *  It has no attention rules of its own: it takes the interrupts of the projected
 *  snapshots. An item waits for a short time before it is sent. In that time it is
 *  dropped when it is no longer actionable (answered, read, dismissed), and a
 *  device is skipped when one of its pages reports that it has shown the item. A
 *  page that is closed or frozen cannot report, and that device gets the push. */

import type { AttentionItem, AttentionSnapshot } from '../attention-projection'
import type { PushItem } from './send'

/** Long enough for an open page to show the item and report it. */
export const PUSH_DELAY_MS = 5_000

interface Pending {
  item: PushItem
  shownOn: Set<string>
  timer: ReturnType<typeof setTimeout>
}

function isPushItem(item: AttentionItem): item is PushItem {
  return item.type === 'session_blocked' || item.type === 'session_idle'
}

export class PushQueue {
  private readonly pending = new Map<string, Pending>()
  private readonly deliver: (item: PushItem, shownOn: ReadonlySet<string>) => void

  /** `deliver` sends `item` to every device whose endpoint is not in `shownOn`. */
  constructor(deliver: (item: PushItem, shownOn: ReadonlySet<string>) => void) {
    this.deliver = deliver
  }

  /** Must see a snapshot before the pages do, so that a report finds its item. */
  onSnapshot(snapshot: AttentionSnapshot): void {
    const actionable = new Map(
      [...snapshot.needsYou, ...snapshot.ready].filter(isPushItem).map((item) => [item.generation, item]),
    )
    for (const [generation, entry] of this.pending) {
      const current = actionable.get(generation)
      if (current) entry.item = current
      else this.drop(generation, entry)
    }
    for (const [generation, item] of actionable) {
      if (!item.interrupt || this.pending.has(generation)) continue
      const timer = setTimeout(() => this.fire(generation), PUSH_DELAY_MS)
      timer.unref()
      this.pending.set(generation, { item, shownOn: new Set(), timer })
    }
  }

  /** A page of the device with this endpoint has shown these generations. */
  markShown(endpoint: string, generations: readonly string[]): void {
    for (const generation of generations) this.pending.get(generation)?.shownOn.add(endpoint)
  }

  stop(): void {
    for (const [generation, entry] of this.pending) this.drop(generation, entry)
  }

  private fire(generation: string): void {
    const entry = this.pending.get(generation)
    if (!entry) return
    this.pending.delete(generation)
    this.deliver(entry.item, entry.shownOn)
  }

  private drop(generation: string, entry: Pending): void {
    clearTimeout(entry.timer)
    this.pending.delete(generation)
  }
}
