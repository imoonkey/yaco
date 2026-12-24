import { readFile, writeFile, mkdir, rename } from 'fs/promises'
import { join } from 'path'
import { uiStateDir } from 'yaco-cli/core/paths'
import { withKeyedLock } from './keyed-lock'

const UI_STATE_DIR = uiStateDir()

/** Every read-modify-write of these files runs under one lock. */
const withLock = <T>(fn: () => Promise<T>): Promise<T> => withKeyedLock(UI_STATE_DIR, fn)

/** The content of a file, or undefined when it is missing or no JSON. */
async function readJson(name: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(join(UI_STATE_DIR, name), 'utf-8'))
  } catch {
    return undefined
  }
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

/** Swap a file in by a rename: a read takes no lock, and must not see half a file.
 *  Call it inside `withLock`, so that one write at a time uses the temporary name. */
async function replaceFile(name: string, data: unknown): Promise<void> {
  await mkdir(UI_STATE_DIR, { recursive: true })
  const file = join(UI_STATE_DIR, name)
  await writeFile(`${file}.tmp`, JSON.stringify(data, null, 2), 'utf-8')
  await rename(`${file}.tmp`, file)
}

const PINNED_FILE = 'pinned-sessions.json'

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((s) => typeof s === 'string')

/** The pinned sessions by project, without the entries that are not valid. */
export async function getAllPinnedSessions(): Promise<Map<string, string[]>> {
  const entries = Object.entries(asRecord(await readJson(PINNED_FILE)))
  return new Map(entries.filter((entry): entry is [string, string[]] => isStringArray(entry[1])))
}

export async function getPinnedSessions(project: string): Promise<string[]> {
  return (await getAllPinnedSessions()).get(project) ?? []
}

export async function setPinnedSessions(project: string, sessions: string[]): Promise<void> {
  await withLock(async () => {
    const pinned = await getAllPinnedSessions()
    if (sessions.length === 0) pinned.delete(project)
    else pinned.set(project, sessions)
    await replaceFile(PINNED_FILE, Object.fromEntries(pinned))
  })
}

/** Put the new names of sessions in the place of the old ones. False when none is pinned. */
export async function renamePinnedSessions(project: string, renames: ReadonlyMap<string, string>): Promise<boolean> {
  return withLock(async () => {
    const pinned = await getAllPinnedSessions()
    const sessions = pinned.get(project) ?? []
    if (!sessions.some(name => renames.has(name))) return false
    pinned.set(project, [...new Set(sessions.map(name => renames.get(name) ?? name))])
    await replaceFile(PINNED_FILE, Object.fromEntries(pinned))
    return true
  })
}

const WATERMARKS_FILE = 'unread-watermarks.json'

/** Monotonic ack/clear watermarks (spec §5.3). Every map is `key → server-time
 *  ms`; a watermark only ever advances (`max`), never goes backwards.
 *   - `projectReadAt`   — ack a whole project up to a server timestamp.
 *   - `sessionReadAt`   — ack a session key (`<proj>::<name>`) up to a ts.
 *   - `taskReadAt`      — ack a task key (`<proj>::<id>`) up to a ts.
 *   - `recentClearedAt` — clear a project's read/resolved/FYI history up to a ts. */
type UnreadWatermarks = {
  projectReadAt: Record<string, number>
  sessionReadAt: Record<string, number>
  taskReadAt: Record<string, number>
  recentClearedAt: Record<string, number>
}

/** A partial set of watermark maps — what ack/clear/PUT hand to the max-merge. */
export type UnreadWatermarksPatch = Partial<UnreadWatermarks>

const WATERMARK_KEYS = ['projectReadAt', 'sessionReadAt', 'taskReadAt', 'recentClearedAt'] as const

function validNumberMap(value: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(asRecord(value))) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
  }
  return out
}

/** The stored watermarks. A map that is missing or not valid is empty. */
export async function getUnreadWatermarks(): Promise<UnreadWatermarks> {
  const stored = asRecord(await readJson(WATERMARKS_FILE))
  return {
    projectReadAt: validNumberMap(stored.projectReadAt),
    sessionReadAt: validNumberMap(stored.sessionReadAt),
    taskReadAt: validNumberMap(stored.taskReadAt),
    recentClearedAt: validNumberMap(stored.recentClearedAt),
  }
}

/** Merge a watermark patch into the stored file MONOTONICALLY: for every key, the
 *  stored value becomes `max(existing, incoming)` and non-finite / lower incoming
 *  values are dropped. A watermark can never go backwards (spec §5.3, H8/H9), so
 *  a client PUTting an older value — or a clock-skewed ack — cannot lower it.
 *  Read-modify-write runs under the shared lock. Returns the merged
 *  watermarks so callers can stamp the persisted values back to the client. */
export async function mergeUnreadWatermarks(patch: UnreadWatermarksPatch): Promise<UnreadWatermarks> {
  return withLock(async () => {
    const current = await getUnreadWatermarks()
    for (const mapKey of WATERMARK_KEYS) {
      const incoming = validNumberMap(patch[mapKey])
      const target = current[mapKey]
      for (const [k, v] of Object.entries(incoming)) {
        const existing = target[k]
        if (existing === undefined || v > existing) target[k] = v
      }
    }

    await replaceFile(WATERMARKS_FILE, current)
    return current
  })
}

const DISMISSED_ACT_GEN_FILE = 'dismissed-act-generations.json'

async function writeDismissedSet(set: Set<string>): Promise<void> {
  await replaceFile(DISMISSED_ACT_GEN_FILE, [...set].sort())
}

/** Per-generation ACT dismiss tombstones (design §"ACT dismiss is a generation
 *  tombstone"). A JSON array of generation ids on disk, surfaced as a `Set` in
 *  memory. A dismissed generation is ACKED by the projector (muted in Recent,
 *  never in `needsYou`); a re-entry mints a new id and re-surfaces. The store is
 *  mutated only by the LOCKED `add`/`remove` ops below — never a blind whole-set
 *  overwrite — so an engine prune and a concurrent `/dismiss` add commute. */
export async function getDismissedActGenerations(): Promise<Set<string>> {
  const raw = await readJson(DISMISSED_ACT_GEN_FILE)
  return new Set(Array.isArray(raw) ? raw.filter((g): g is string => typeof g === 'string') : [])
}

/** Add `generation` under the shared write lock (read CURRENT on-disk set → union
 *  → write). T4's `POST /attention/dismiss` calls this; it cannot be clobbered by
 *  a concurrent prune because the prune only subtracts ids it proved dead. */
export async function addDismissedActGeneration(generation: string): Promise<void> {
  await withLock(async () => {
    const current = await getDismissedActGenerations()
    if (current.has(generation)) return
    current.add(generation)
    await writeDismissedSet(current)
  })
}

/** Remove `dead` under the shared write lock (read CURRENT on-disk set → subtract
 *  → write). The engine passes the ids it PROVED dead this snapshot; `current \
 *  dead` preserves every other id, so a concurrently-added still-live tombstone
 *  survives. No-op (no write) when nothing in `dead` is present. */
export async function removeDismissedActGenerations(dead: Iterable<string>): Promise<void> {
  const deadSet = new Set(dead)
  if (deadSet.size === 0) return
  await withLock(async () => {
    const current = await getDismissedActGenerations()
    let changed = false
    for (const g of deadSet) if (current.delete(g)) changed = true
    if (changed) await writeDismissedSet(current)
  })
}
