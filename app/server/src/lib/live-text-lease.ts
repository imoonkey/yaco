/** The hook of an agent writes its text only while this file is there, and each `/chat` read
 * keeps it. Two servers can share a home: one can delete the file of the other, which makes it
 * again. -> See: doc/main/app/ui/chat-view.md#live-text */

import { rmSync } from 'node:fs'
import { dropAllLiveText, dropLiveText, liveTextFile, openLiveText, readLiveText, type LiveText } from 'yaco-cli/core/agent/live-text'
import { LEASE_MS } from './chat-watch'

type Session = Parameters<typeof liveTextFile>[0]

/** By file. */
const leases = new Map<string, NodeJS.Timeout>()
/** The server answers for a while after its cleanup. */
let stopped = false
const opening = new Set<Promise<void>>()

const warn = (path: string) => (err: unknown) => console.warn(`[live-text] ${path}:`, err)

/** Null when it has none. Without one the Chat has no preview, so a failure is no error of the
 * read. */
export async function leaseLiveText(session: Session): Promise<string | null> {
  const path = liveTextFile(session)
  if (!path || stopped) return null
  // First the lease: a file that is made without one would stay.
  const held = leases.get(path)
  if (held) held.refresh()
  else leases.set(path, setTimeout(() => {
    leases.delete(path)
    void dropLiveText(path).catch(warn(path))
  }, LEASE_MS).unref())
  const open = openLiveText(path)
    .then(() => (stopped ? dropLiveText(path) : undefined))
    .finally(() => opening.delete(open))
  opening.add(open)
  try {
    await open
    return stopped ? null : path
  } catch (err) {
    warn(path)(err)
    return null
  }
}

/** Without it the Chat still has the tools and the clock. */
export const liveTextOf = (session: Session, turn: string): Promise<LiveText | undefined> =>
  readLiveText(session, turn).catch((err: unknown) => {
    warn(session.handle)(err)
    return undefined
  })

/** A server that crashed left its files. */
export function startLiveText(): Promise<void> {
  stopped = false
  return dropAllLiveText().catch(warn('cleanup'))
}

/** The files are gone when it returns, for a process that exits; but one that a read makes at
 * that moment is gone only when the promise ends. */
export async function stopLiveText(): Promise<void> {
  stopped = true
  for (const [path, lease] of leases) {
    clearTimeout(lease)
    try { rmSync(path, { force: true }) } catch (err) { warn(path)(err) } // The rest of the exit goes on.
  }
  leases.clear()
  await Promise.allSettled(opening)
}
