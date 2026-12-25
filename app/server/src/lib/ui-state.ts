import { readFile, writeFile, mkdir, rename } from 'fs/promises'
import { join } from 'path'
import { uiStateDir } from 'yaco-cli/core/paths'
import { withKeyedLock } from './keyed-lock'
import { setAsideIfDamaged } from './set-aside'

const UI_STATE_DIR = uiStateDir()

const withLock = <T>(fn: () => Promise<T>): Promise<T> => withKeyedLock(UI_STATE_DIR, fn)

/** Each write starts from a read. So a file that cannot be read now is an error and not empty, or
 * the write would lose what is in it. A damaged one is empty here, and the write keeps its text. */
async function readJson(name: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(join(UI_STATE_DIR, name), 'utf-8'))
  } catch (err) {
    if (err instanceof SyntaxError || (err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw err
  }
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

/** By a rename: a read takes no lock, and must not see half a file. Call it inside `withLock`, so
 * that one write at a time uses the temporary name. */
async function replaceFile(name: string, data: unknown): Promise<void> {
  await mkdir(UI_STATE_DIR, { recursive: true })
  const file = join(UI_STATE_DIR, name)
  setAsideIfDamaged(file)
  await writeFile(`${file}.tmp`, JSON.stringify(data, null, 2), { flush: true })
  await rename(`${file}.tmp`, file)
}

const PINNED_FILE = 'pinned-sessions.json'

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((s) => typeof s === 'string')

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

type UnreadWatermarks = {
  projectReadAt: Record<string, number>
  sessionReadAt: Record<string, number>
  taskReadAt: Record<string, number>
  recentClearedAt: Record<string, number>
}

export type UnreadWatermarksPatch = Partial<UnreadWatermarks>

const WATERMARK_KEYS = ['projectReadAt', 'sessionReadAt', 'taskReadAt', 'recentClearedAt'] as const

function validNumberMap(value: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(asRecord(value))) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
  }
  return out
}

export async function getUnreadWatermarks(): Promise<UnreadWatermarks> {
  const stored = asRecord(await readJson(WATERMARKS_FILE))
  return {
    projectReadAt: validNumberMap(stored.projectReadAt),
    sessionReadAt: validNumberMap(stored.sessionReadAt),
    taskReadAt: validNumberMap(stored.taskReadAt),
    recentClearedAt: validNumberMap(stored.recentClearedAt),
  }
}

/** The larger value wins, so an old value or a wrong clock cannot lower it. Returns what is
 * stored now. */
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

/** Change it only with `add` and `remove` below, never as a whole: the engine and a `/dismiss`
 * can write at the same time. */
export async function getDismissedActGenerations(): Promise<Set<string>> {
  const raw = await readJson(DISMISSED_ACT_GEN_FILE)
  return new Set(Array.isArray(raw) ? raw.filter((g): g is string => typeof g === 'string') : [])
}

export async function addDismissedActGeneration(generation: string): Promise<void> {
  await withLock(async () => {
    const current = await getDismissedActGenerations()
    if (current.has(generation)) return
    current.add(generation)
    await writeDismissedSet(current)
  })
}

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
