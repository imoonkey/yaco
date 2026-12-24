import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'fs/promises'
import { dirname } from 'path'
import { projectEventsFile } from 'yaco-cli/core/paths'
import { withKeyedLock } from './keyed-lock'

/** One line of `~/.yaco/projects/<id>/events.jsonl`. Immutable once appended. */
export interface YacoEvent {
  id: string
  ts: string
  kind: string
  projectId: string
  taskId?: string
  sessionId?: string
  payload?: Record<string, unknown>
}

/** What the writer takes: it stamps `projectId` itself. */
export type EventInput = Omit<YacoEvent, 'projectId'>

/** FIFO retention per project log: once the file passes EVENTS_MAX_BYTES, drop the
 *  oldest lines down to the newest EVENTS_KEEP_BYTES. An attention pass goes
 *  through every event, so this bounds it. Only Recent history loses rows:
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

/** Append a single event line to `~/.yaco/projects/<projectId>/events.jsonl`.
 *
 *  Idempotent by id: an `id` that is already in the log is a no-op and returns the
 *  existing event — so a producer restart or safety-net re-observation can never
 *  mint a duplicate generation (spec §4). */
export async function appendEvent(projectId: string, input: EventInput): Promise<YacoEvent> {
  const { id, ts, kind, ...subject } = input
  const event: YacoEvent = { id, ts, kind, projectId, ...subject }
  const file = projectEventsFile(projectId)
  // One writer at a time, so that concurrent appends do not mix their bytes.
  return withKeyedLock(file, async () => {
    await mkdir(dirname(file), { recursive: true })
    const existing = (await loadLog(file)).find((e) => e.id === id)
    if (existing) return existing
    await appendFile(file, JSON.stringify(event) + '\n', 'utf-8')
    await trimOldest(file)
    return event
  })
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
export async function readEvents(projectId: string): Promise<readonly YacoEvent[]> {
  return loadLog(projectEventsFile(projectId))
}
