/** Watches what a visible Chat reads now, the provider log, the folder of the running
 *  tools and the live text, and signals each change.
 *
 *  Each `/chat` read renews a lease on each. A chat that closed, or a
 *  tab that is gone, reads no more, so its leases run out and take the watches with them.
 *  Without a watch the chat polls, so a failure here only makes it slower.
 *  -> See: doc/main/app/ui/chat-view.md */

import { watch, type FSWatcher } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { broadcastChat } from './notify'

/** Longer than two polls of an idle Chat (4 s). */
export const LEASE_MS = 10_000
/** A record can arrive in several writes. The window does not start again with each of
 *  them, or an agent that writes all the time would never be signaled. */
export const JOIN_MS = 50

export type Watched = 'log' | 'tools' | 'text'

interface Lease {
  /** The device and inode: a new log has others, and so has a replaced log of the same
   *  name. Null when it was moved or deleted, because the next file can get its number. */
  file: string | null
  watcher: FSWatcher
  expiry: NodeJS.Timeout
  signal?: NodeJS.Timeout
}

/** By `<what> <handle>`. */
const leases = new Map<string, Lease>()

function release(key: string): void {
  const lease = leases.get(key)
  if (!lease) return
  leases.delete(key)
  lease.watcher.close()
  clearTimeout(lease.expiry)
  clearTimeout(lease.signal)
}

/** Keep a watch on `path`, which `handle` has now, for `LEASE_MS`. A path that is another
 *  file than before, also under the same name, is watched in its place. */
export async function watchChat(handle: string, what: Watched, path: string | null): Promise<void> {
  const key = `${what} ${handle}`
  const file = path && await stat(path).then(({ dev, ino }) => `${dev}:${ino}`, () => null)
  // No await from here on: two reads at once must not both add a watch.
  const held = leases.get(key)
  if (held?.file && held.file === file) {
    held.expiry.refresh()
    return
  }
  // A second client still shows the log before this one.
  if (held) broadcastChat(handle)
  release(key)
  if (!path || !file) return
  try {
    const watcher = watch(path, { persistent: false }, (event, name) => {
      const lease = leases.get(key)
      if (lease?.watcher !== watcher) return
      // A folder names each file that comes or goes; its own name means itself.
      if (event === 'rename' && (what !== 'tools' || name === basename(path))) lease.file = null
      lease.signal ??= setTimeout(() => {
        lease.signal = undefined
        broadcastChat(handle)
      }, JOIN_MS)
    })
    watcher.on('error', (err) => {
      console.warn(`[chat-watch] the watch on ${path} failed:`, err)
      if (leases.get(key)?.watcher === watcher) release(key)
    })
    leases.set(key, { file, watcher, expiry: setTimeout(() => release(key), LEASE_MS).unref() })
  } catch (err) {
    console.warn(`[chat-watch] cannot watch ${path}:`, err)
  }
}

export function stopChatWatches(): void {
  for (const key of [...leases.keys()]) release(key)
}
