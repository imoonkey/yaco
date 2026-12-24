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
  /** Absolute: where the agent worked. */
  cwd?: string;
}

const isPrompt = ({ contents }: LogRecord): boolean => contents.some(({ kind }) => kind === "user");
const isFirstPrompt = (record: LogRecord): boolean => record.startsFirstTurn === true && isPrompt(record);

/** The context of each record of `page`. Records are the newest first, here and from
 *  `readOlder`, which gives those before the last ones, or none when there are no more or
 *  they are too far back. What is not found is not said: in doubt an item is shown. */
export async function contextsOf(page: LogRecord[], readOlder: () => Promise<LogRecord[]>): Promise<RecordContext[]> {
  const log = [...page];

  /** False when there are no older records. */
  async function readMore(): Promise<boolean> {
    const older = await readOlder();
    log.push(...older);
    return older.length > 0;
  }
  async function findBefore(index: number, test: (record: LogRecord) => boolean): Promise<LogRecord | undefined> {
    for (let i = index + 1; i < log.length || (await readMore()); i++) {
      if (test(log[i]!)) return log[i];
    }
    return undefined;
  }

  /** The prompt that starts the branch. It follows the same record. */
  async function leftPrompt(record: LogRecord, index: number): Promise<LogRecord | undefined> {
    const first = isFirstPrompt(record) ? await findBefore(index, isFirstPrompt) : undefined;
    const { parentId } = record;
    if (first || parentId === undefined) return first;
    const found = await findBefore(index, (other) => other.id === parentId || other.parentId === parentId);
    return found && found.id !== parentId && isPrompt(found) ? found : undefined;
  }

  const contexts: RecordContext[] = [];
  for (const [index, record] of page.entries()) {
    const cwd = record.cwd === null ? (await findBefore(index, (other) => typeof other.cwd === "string"))?.cwd : record.cwd;
    contexts.push({ leaves: (await leftPrompt(record, index))?.offset, cwd: cwd ?? undefined });
  }
  return contexts;
}
