/** Decides which attention items become a push, and for which devices.
 *
 *  It has no attention rules of its own: it takes the interrupts of the projected
 *  snapshots. An item waits for a short time before it is sent. In that time it is
 *  dropped when it is no longer actionable (answered, read, dismissed), and a
 *  device is skipped when one of its pages reports that it has shown the item. A
 *  page that is closed or frozen cannot report, and that device gets the push.
 *  While another block of the session hides the item, or its parent agent owns it, it
 *  waits again. */

import type { AttentionItem, AttentionSnapshot } from '../attention-projection'
import type { PushItem } from './send'

/** Long enough for an open page to show the item and report it. */
export const PUSH_DELAY_MS = 5_000

interface Pending {
  shownOn: Set<string>
  timer: ReturnType<typeof setTimeout>
  /** Its delivery runs: another name of the session makes no second push. */
  sending: boolean
}

/** Sends `item` to every device whose endpoint is not in `shownOn`. The set is live:
 *  it can still grow while `deliver` prepares. */
type Deliver = (item: PushItem, shownOn: ReadonlySet<string>) => Promise<void>

function isPushItem(item: AttentionItem): item is PushItem {
  return item.type === 'session_blocked' || item.type === 'session_idle'
}

function pushItems(snapshot: AttentionSnapshot): PushItem[] {
  return [...snapshot.needsYou, ...snapshot.ready].filter(isPushItem)
}

export class PushQueue {
  private readonly pending = new Map<string, Pending>()
  private readonly readSnapshot: () => Promise<AttentionSnapshot>
  private readonly deliver: Deliver

  constructor(readSnapshot: () => Promise<AttentionSnapshot>, deliver: Deliver) {
    this.readSnapshot = readSnapshot
    this.deliver = deliver
  }

  /** Must see a snapshot before the pages do, so that a report finds its item. */
  onSnapshot(snapshot: AttentionSnapshot): void {
    const actionable = new Map(pushItems(snapshot).map((item) => [item.generation, item]))
    for (const [generation, entry] of this.pending) {
      if (!actionable.has(generation) && !snapshot.hidden.includes(generation)) this.drop(generation, entry)
    }
    for (const [generation, item] of actionable) {
      if (!item.interrupt || this.pending.has(generation)) continue
      this.pending.set(generation, { shownOn: new Set(), timer: this.schedule(generation), sending: false })
    }
  }

  private schedule(generation: string): Pending['timer'] {
    const timer = setTimeout(() => {
      this.fire(generation).catch((err: Error) => console.error(`[web-push] ${err.message}`))
    }, PUSH_DELAY_MS)
    timer.unref()
    return timer
  }

  /** The session of an item has another name now. */
  rename(from: string, to: string): void {
    const entry = this.pending.get(from)
    if (!entry || entry.sending) return
    this.drop(from, entry)
    this.pending.set(to, { ...entry, timer: this.schedule(to) })
  }

  /** A page of the device with this endpoint has shown these generations. */
  markShown(endpoint: string, generations: readonly string[]): void {
    for (const generation of generations) this.pending.get(generation)?.shownOn.add(endpoint)
  }

  stop(): void {
    for (const [generation, entry] of this.pending) this.drop(generation, entry)
  }

  private async fire(generation: string): Promise<void> {
    let hidden: Pending | undefined
    try {
      // An answer or a read can be saved while the engine has not projected it yet.
      // This read says nothing about other items: it can be older than their edge.
      const snapshot = await this.readSnapshot()
      const item = pushItems(snapshot).find((i) => i.generation === generation)
      const entry = this.pending.get(generation)
      if (snapshot.hidden.includes(generation)) hidden = entry
      if (item && entry) {
        entry.sending = true
        await this.deliver(item, entry.shownOn)
      }
    } finally {
      this.pending.delete(generation)
    }
    if (hidden) this.pending.set(generation, { ...hidden, timer: this.schedule(generation) })
  }

  private drop(generation: string, entry: Pending): void {
    clearTimeout(entry.timer)
    this.pending.delete(generation)
  }
}
