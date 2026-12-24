/** Resolved for each item, so that pages join in any order. -> See:
 * `doc/main/cli/providers.md#chat-transcript` */

import type { LineContent } from "./transcript-items.ts";

export interface LogRecord extends LineContent {
  offset: number;
}

export interface RecordContext {
  /** All from this offset up to the record is a branch that was left. */
  leaves?: number;
  /** Absolute. Null when it is too far back to know. */
  cwd?: string | null;
}

/** In bytes before the record, not before the page, so that each read says the same of it. */
const HORIZON = 8 * 1024 * 1024;

const isPrompt = ({ contents }: LogRecord): boolean => contents.some(({ kind }) => kind === "user" || kind === "agent");
const isFirstPrompt = (record: LogRecord): boolean => record.startsFirstTurn === true && isPrompt(record);

/** Some of the records before the last ones, or none at the start of the log. */
export type ReadOlder = () => Promise<LogRecord[]>;

/** Records are the newest first, here and from `readOlder`. */
export async function contextsOf(page: LogRecord[], readOlder: ReadOlder): Promise<RecordContext[]> {
  const log = [...page];

  /** False at the start of the log. */
  async function readMore(): Promise<boolean> {
    const older = await readOlder();
    for (const record of older) log.push(record);
    return older.length > 0;
  }

  async function findBefore(index: number, test: (record: LogRecord) => boolean): Promise<LogRecord | undefined> {
    const end = log[index]!.offset - HORIZON;
    for (let i = index + 1; i < log.length || (await readMore()); i++) {
      if (log[i]!.offset < end) return undefined;
      if (test(log[i]!)) return log[i];
    }
    return undefined;
  }

  /** The prompt that starts the branch follows the same record. */
  async function leftFrom(index: number): Promise<number | undefined> {
    const record = log[index]!;
    const first = isFirstPrompt(record) ? await findBefore(index, isFirstPrompt) : undefined;
    if (first) return first.offset;
    const { parentId } = record;
    if (parentId === undefined) return undefined;
    const found = await findBefore(index, (other) => other.id === parentId || other.parentId === parentId);
    return found && found.id !== parentId && isPrompt(found) ? found.offset : undefined;
  }

  /** The place of the last command before the record, or how far it was looked for. The
   *  next text is older, so its search goes on from here. */
  let command = 0;
  async function commandCwd(index: number): Promise<string | null | undefined> {
    const end = log[index]!.offset - HORIZON;
    for (command = Math.max(command, index + 1); command < log.length || (await readMore()); command++) {
      const { offset, cwd } = log[command]!;
      if (offset < end) return null;
      if (typeof cwd === "string") return cwd;
    }
    return undefined;
  }

  const contexts: RecordContext[] = [];
  for (const [index, { cwd }] of page.entries()) {
    contexts.push({ leaves: await leftFrom(index), cwd: cwd === null ? await commandCwd(index) : cwd });
  }
  return contexts;
}
