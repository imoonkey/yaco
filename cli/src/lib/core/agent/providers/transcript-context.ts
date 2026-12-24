/** What a record of a log means can depend on records before it: which branch it leaves,
 *  and where the agent worked. Both are resolved here, over the start of a page, so that
 *  each item says it whole and the pages join in any order.
 *
 *  -> See: `doc/main/cli/providers.md#chat-transcript`. */

import type { LineContent } from "./transcript-items.ts";

/** A line of the log. */
export interface LogRecord extends LineContent {
  offset: number;
}

export interface RecordContext {
  /** The conversation goes on here from an earlier record: all from this offset up to the
   *  record is a branch that was left, and not in the context of the agent. */
  leaves?: number;
  /** Absolute: where the agent worked. Null when that is too far back to know. */
  cwd?: string | null;
}

/** How far before a record its context is looked for, in bytes. It counts from the record,
 *  not from the page, so that each read says the same of it. */
const HORIZON = 8 * 1024 * 1024;

const isPrompt = ({ contents }: LogRecord): boolean => contents.some(({ kind }) => kind === "user");
const isFirstPrompt = (record: LogRecord): boolean => record.startsFirstTurn === true && isPrompt(record);

/** Gives some of the records before the last ones, or none at the start of the log. It
 *  takes none after the first one that starts before `until`. */
export type ReadOlder = (until: number) => Promise<LogRecord[]>;

/** The context of each record of `page`. Records are the newest first, here and from
 *  `readOlder`. */
export async function contextsOf(page: LogRecord[], readOlder: ReadOlder): Promise<RecordContext[]> {
  const log = [...page];

  /** False at the start of the log. */
  async function readMore(until: number): Promise<boolean> {
    const older = await readOlder(until);
    for (const record of older) log.push(record);
    return older.length > 0;
  }

  /** The nearest record before the one at `index` that passes, within the horizon. */
  async function findBefore(index: number, test: (record: LogRecord) => boolean): Promise<LogRecord | undefined> {
    const end = log[index]!.offset - HORIZON;
    for (let i = index + 1; i < log.length || (await readMore(end)); i++) {
      if (log[i]!.offset < end) return undefined;
      if (test(log[i]!)) return log[i];
    }
    return undefined;
  }

  /** The offset of the prompt that starts the branch. It follows the same record. */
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
    for (command = Math.max(command, index + 1); command < log.length || (await readMore(end)); command++) {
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
