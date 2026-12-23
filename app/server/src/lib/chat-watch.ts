/** Watches the provider logs that a visible Chat reads now, and signals each change.
 *
 *  Each `/chat` read renews a lease on the log that it resolved. A chat that closed, or a
 *  tab that is gone, reads no more, so its lease runs out and takes the watch with it.
 *  Without a watch the chat polls, so a failure here only makes it slower.
 *  -> See: doc/main/app/ui/chat-view.md */

import { watch, type FSWatcher } from 'node:fs'
import { stat } from 'node:fs/promises'
import { broadcastChat } from './notify'

/** Longer than two polls of an idle Chat (4 s). */
export const LEASE_MS = 10_000
/** A record can arrive in several writes. The window does not start again with each of
 *  them, or an agent that writes all the time would never be signaled. */
export const JOIN_MS = 50

interface Lease {
  /** The device and inode: a new log has others, and so has a replaced log of the same
   *  name. Null when it was moved or deleted, because the next file can get its number. */
  file: string | null
  watcher: FSWatcher
  expiry: NodeJS.Timeout
  signal?: NodeJS.Timeout
}

const leases = new Map<string, Lease>()

function release(handle: string): void {
  const lease = leases.get(handle)
  if (!lease) return
  leases.delete(handle)
  lease.watcher.close()
  clearTimeout(lease.expiry)
  clearTimeout(lease.signal)
}

/** Keep a watch on `path`, the log that `handle` has now, for `LEASE_MS`. A log that is
 *  another file than before, also under the same name, is watched in its place. */
export async function watchChatLog(handle: string, path: string | null): Promise<void> {
  const file = path && await stat(path).then(({ dev, ino }) => `${dev}:${ino}`, () => null)
  // No await from here on: two reads at once must not both add a watch.
  const held = leases.get(handle)
  if (held?.file && held.file === file) {
    held.expiry.refresh()
    return
  }
  // A second client still shows the log before this one.
  if (held) broadcastChat(handle)
  release(handle)
  if (!path || !file) return
  try {
    const watcher = watch(path, { persistent: false }, (event) => {
      const lease = leases.get(handle)
      if (lease?.watcher !== watcher) return
      if (event === 'rename') lease.file = null
      lease.signal ??= setTimeout(() => {
        lease.signal = undefined
        broadcastChat(handle)
      }, JOIN_MS)
    })
    watcher.on('error', (err) => {
      console.warn(`[chat-watch] the watch on ${path} failed:`, err)
      if (leases.get(handle)?.watcher === watcher) release(handle)
    })
    leases.set(handle, { file, watcher, expiry: setTimeout(() => release(handle), LEASE_MS).unref() })
  } catch (err) {
    console.warn(`[chat-watch] cannot watch ${path}:`, err)
  }
}

export function stopChatWatches(): void {
  for (const handle of [...leases.keys()]) release(handle)
}
