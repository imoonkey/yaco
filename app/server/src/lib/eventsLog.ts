import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'fs/promises'
import { dirname } from 'path'
import { randomUUID } from 'crypto'
import { projectEventsFile } from 'yaco-cli/core/paths'

/** One line of `~/.yaco/projects/<id>/events.jsonl`. Immutable once appended.
 *  See plan/active/yaco-core/final/schemas/event.schema.json. */
export interface YacoEvent {
  id: string
  ts: string
  kind: string
  projectId: string
  taskId?: string
  sessionId?: string
  payload?: Record<string, unknown>
}

/** Input shape accepted by `appendEvent(projectId, input)`. `projectId` is
 *  supplied as the first arg (and stamped onto the event by the writer), so
 *  callers must NOT pass it inside `input`. `id` and `ts` are optional —
 *  the writer assigns a uuid v4 / ISO now when omitted. */
export type EventInput = Omit<YacoEvent, 'id' | 'ts' | 'projectId'> & Partial<Pick<YacoEvent, 'id' | 'ts'>>

function validate(event: YacoEvent): void {
  if (!event.id) throw new Error('eventsLog: event.id is required')
  if (!event.ts) throw new Error('eventsLog: event.ts is required')
  if (!event.kind) throw new Error('eventsLog: event.kind is required')
  if (!event.projectId) throw new Error('eventsLog: event.projectId is required')
}

/** FIFO retention per project log: once the file passes EVENTS_MAX_BYTES, drop the
 *  oldest lines down to the newest EVENTS_KEEP_BYTES. Every attention pass reads
 *  every log in full, so this bounds that read. Only Recent history loses rows:
 *  live ACT/REVIEW are projected from live state, and boot reconciliation
 *  re-appends any still-open generation it cannot find. */
export const EVENTS_MAX_BYTES = 1024 * 1024
export const EVENTS_KEEP_BYTES = 512 * 1024

/** Drop the oldest whole lines of an over-cap log. Runs under the write lock (the
 *  server is the only writer), and swaps the file in by rename so a concurrent
 *  reader sees either the old or the trimmed log, never a partial one. */
async function trimOldest(file: string): Promise<void> {
  if ((await stat(file)).size <= EVENTS_MAX_BYTES) return
  const buf = await readFile(file)
  const cut = buf.indexOf(0x0a, buf.length - EVENTS_KEEP_BYTES - 1)
  const tmp = `${file}.trim`
  await writeFile(tmp, buf.subarray(cut + 1))
  await rename(tmp, file)
}

/** Serialize one writer at a time per file so concurrent appends don't interleave bytes. */
const writeLocks = new Map<string, Promise<void>>()

async function withWriteLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const prev = writeLocks.get(file) ?? Promise.resolve()
  let release!: () => void
  const next = new Promise<void>((r) => { release = r })
  writeLocks.set(file, next)
  try {
    await prev
    return await fn()
  } finally {
    release()
    if (writeLocks.get(file) === next) writeLocks.delete(file)
  }
}

/** Append a single event line to `~/.yaco/projects/<projectId>/events.jsonl`.
 *  Assigns `id` (uuid v4) and `ts` (ISO) if the caller omitted them.
 *
 *  Idempotent by id: when the caller supplies an `id` that already exists in the
 *  log, this is a no-op and returns the existing event — so a producer restart
 *  or safety-net re-observation can never mint a duplicate generation (spec §4).
 *  Auto-generated uuids are unique, so this only constrains stable caller ids. */
export async function appendEvent(projectId: string, input: EventInput): Promise<YacoEvent> {
  const event: YacoEvent = {
    id: input.id ?? randomUUID(),
    ts: input.ts ?? new Date().toISOString(),
    kind: input.kind,
    projectId,
    ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
    ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
    ...(input.payload !== undefined ? { payload: input.payload } : {}),
  }
  validate(event)

  const file = projectEventsFile(projectId)
  return withWriteLock(file, async () => {
    await mkdir(dirname(file), { recursive: true })
    if (input.id !== undefined) {
      const existing = (await loadLog(file)).find((e) => e.id === input.id)
      if (existing) return existing
    }
    await appendFile(file, JSON.stringify(event) + '\n', 'utf-8')
    await trimOldest(file)
    return event
  })
}

export interface ReadEventsOptions {
  /** Only return events whose `kind` is in this set. */
  kinds?: string[]
  /** Cap the number of events returned (most-recent N, after filtering). */
  limit?: number
}

const SNIPPET_MAX = 120

/** Render a malformed line for the log: control bytes neutralized so a corrupt
 *  line can't emit an escape sequence into the operator's terminal (the observed
 *  corruption was a terminal OSC reply prepended to an event), and truncated so
 *  one bad line can't dump a file's worth of text into the log. */
function snippet(line: string): string {
  const printable = line.replace(/[\u0000-\u001f\u007f]/g, '\ufffd')
  return printable.length > SNIPPET_MAX ? `${printable.slice(0, SNIPPET_MAX)}…` : printable
}

/** The events of one log text. A malformed line is skipped with one bounded warning
 *  that names its number, so a single bad write can't poison the stream. */
function parseLog(file: string, raw: string): YacoEvent[] {
  const out: YacoEvent[] = []
  for (const [i, line] of raw.split('\n').entries()) {
    if (!line) continue
    let ev: YacoEvent | null
    try {
      ev = JSON.parse(line) as YacoEvent | null
    } catch {
      console.warn(`[eventsLog] skipping malformed line ${i + 1} in ${file}: ${snippet(line)}`)
      continue
    }
    if (ev?.id && ev.ts && ev.kind && ev.projectId) out.push(ev)
  }
  return out
}

/** The parsed logs, each with the stamp of the file it came from. Every attention
 *  pass reads every log, and between two passes almost none of them changes. */
const parsedLogs = new Map<string, { stamp: string; events: readonly YacoEvent[] }>()

async function loadLog(file: string): Promise<readonly YacoEvent[]> {
  try {
    // The stamp is taken before the read: a write in between only costs one more read.
    const { ino, size, mtimeMs } = await stat(file)
    const stamp = `${ino}:${size}:${mtimeMs}`
    const known = parsedLogs.get(file)
    if (known?.stamp === stamp) return known.events
    const events = parseLog(file, await readFile(file, 'utf-8'))
    parsedLogs.set(file, { stamp, events })
    return events
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    parsedLogs.delete(file)
    return []
  }
}

/** The events of a project, oldest first; [] when it has no log. The event objects are
 *  shared between calls: do not change them. */
export async function readEvents(projectId: string, options: ReadEventsOptions = {}): Promise<YacoEvent[]> {
  const kinds = options.kinds?.length ? new Set(options.kinds) : null
  const events = (await loadLog(projectEventsFile(projectId))).filter((ev) => !kinds || kinds.has(ev.kind))
  return options.limit !== undefined && options.limit >= 0 ? events.slice(Math.max(0, events.length - options.limit)) : events
}
