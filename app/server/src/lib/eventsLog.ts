import { appendFile, mkdir, open, readFile, rename, stat, writeFile } from 'fs/promises'
import { dirname } from 'path'
import { projectEventsFile } from 'yaco-cli/core/paths'
import { withKeyedLock } from './keyed-lock'

export interface YacoEvent {
  id: string
  ts: string
  kind: string
  projectId: string
  taskId?: string
  sessionId?: string
  payload?: Record<string, unknown>
}

export type EventInput = Omit<YacoEvent, 'projectId'>

export const EVENTS_MAX_BYTES = 1024 * 1024
export const EVENTS_KEEP_BYTES = 512 * 1024

/** Under the write lock. By rename, so that a reader never sees a part. */
async function trimOldest(file: string): Promise<void> {
  if ((await stat(file)).size <= EVENTS_MAX_BYTES) return
  const buf = await readFile(file)
  const cut = buf.indexOf(0x0a, buf.length - EVENTS_KEEP_BYTES - 1)
  const tmp = `${file}.trim`
  await writeFile(tmp, buf.subarray(cut + 1))
  await rename(tmp, file)
}

async function endsInLine(file: string): Promise<boolean> {
  const { size } = await stat(file).catch(() => ({ size: 0 }))
  if (size === 0) return true
  const handle = await open(file, 'r')
  try {
    return (await handle.read(Buffer.alloc(1), 0, 1, size - 1)).buffer[0] === 0x0a
  } finally {
    await handle.close()
  }
}

export async function appendEvent(projectId: string, input: EventInput): Promise<YacoEvent> {
  const { id, ts, kind, ...subject } = input
  const event: YacoEvent = { id, ts, kind, projectId, ...subject }
  const file = projectEventsFile(projectId)
  return withKeyedLock(file, async () => {
    await mkdir(dirname(file), { recursive: true })
    const existing = (await loadLog(file)).find((e) => e.id === id)
    if (existing) return existing
    // After a crash the last line can be cut: a new event behind it would be lost with it.
    const start = await endsInLine(file) ? '' : '\n'
    await appendFile(file, `${start}${JSON.stringify(event)}\n`, 'utf-8')
    await trimOldest(file)
    return event
  })
}

const SNIPPET_MAX = 120

/** A bad line can hold an escape sequence, which must not get to the terminal of the operator. */
function snippet(line: string): string {
  const printable = line.replace(/[\u0000-\u001f\u007f]/g, '\ufffd')
  return printable.length > SNIPPET_MAX ? `${printable.slice(0, SNIPPET_MAX)}…` : printable
}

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

const parsedLogs = new Map<string, { stamp: string; events: readonly YacoEvent[] }>()

async function loadLog(file: string): Promise<readonly YacoEvent[]> {
  try {
    // Before the read: a write in between only costs one more read.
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

/** Oldest first. The event objects are shared between calls: do not change them. */
export async function readEvents(projectId: string): Promise<readonly YacoEvent[]> {
  return loadLog(projectEventsFile(projectId))
}
