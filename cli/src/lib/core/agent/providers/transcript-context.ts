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

/** The context of each record of `page`. Records are the newest first, here and from
 *  `readOlder`, which gives some of those before the last ones, or none at the start of
 *  the log. */
export async function contextsOf(page: LogRecord[], readOlder: () => Promise<LogRecord[]>): Promise<RecordContext[]> {
  const log = [...page];

  /** False at the start of the log. */
  async function readMore(): Promise<boolean> {
    const older = await readOlder();
    log.push(...older);
    return older.length > 0;
  }
  /** The place in `log` of the nearest record before `index` that passes. Undefined when
   *  there is none, null when the horizon ends the search. */
  async function findBefore(index: number, test: (record: LogRecord) => boolean): Promise<number | null | undefined> {
    const end = log[index]!.offset - HORIZON;
    for (let i = index + 1; i < log.length || (await readMore()); i++) {
      if (log[i]!.offset < end) return null;
      if (test(log[i]!)) return i;
    }
    return undefined;
  }

  /** The offset of the prompt that starts the branch. It follows the same record. */
  async function leftFrom(index: number): Promise<number | undefined> {
    const record = log[index]!;
    const { parentId } = record;
    const isFirst = isFirstPrompt(record);
    if (!isFirst && parentId === undefined) return undefined;
    const at = await findBefore(index, isFirst ? isFirstPrompt : (other) => other.id === parentId || other.parentId === parentId);
    const found = typeof at === "number" ? log[at]! : undefined;
    return found && isPrompt(found) && (isFirst || found.id !== parentId) ? found.offset : undefined;
  }

  /** Where the last command before the record ran. A command serves all texts after it,
   *  up to the next one. */
  let command = -1;
  async function commandCwd(index: number): Promise<string | null | undefined> {
    if (command <= index) {
      const at = await findBefore(index, ({ cwd }) => typeof cwd === "string");
      if (at === null) return null;
      command = at ?? Infinity;
    }
    const found = log[command];
    return found && found.offset < log[index]!.offset - HORIZON ? null : found?.cwd;
  }

  const contexts: RecordContext[] = [];
  for (const [index, { cwd }] of page.entries()) {
    contexts.push({ leaves: await leftFrom(index), cwd: cwd === null ? await commandCwd(index) : cwd });
  }
  return contexts;
}
