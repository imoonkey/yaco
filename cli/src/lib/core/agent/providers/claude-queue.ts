import { readLines } from "./output.ts";

interface QueueChange { operation: unknown; content: unknown }

/** Each change of the queue of Claude is a record. With `queue`, the messages that waited at `from`. */
async function* queueChanges(logPath: string, queue: string[], from = 0, to = Infinity): AsyncGenerator<QueueChange> {
  for await (const line of readLines(logPath, from, to)) {
    if (!line.includes('"queue-operation"')) continue;
    const { type, operation, content } = parse(line);
    if (type !== "queue-operation") continue;
    if (operation === "enqueue") {
      queue.push(typeof content === "string" ? content : "");
      continue;
    }
    const at = typeof content === "string" ? queue.indexOf(content) : 0;
    if (at !== -1) queue.splice(at, 1);
    yield { operation, content };
  }
}

/** What waits in the queue at the byte `to` of the log, oldest first. */
export async function claudeQueue(logPath: string, to?: number): Promise<string[]> {
  const queue: string[] = [];
  for await (const _ of queueChanges(logPath, queue, 0, to));
  return queue;
}

/** Where the messages of `queue` went after the byte `from`: all into the input box, or all to the
 * agent. Null while the log says neither, thus also when only some came back. */
export async function leftQueue(logPath: string, from: number, queue: readonly string[]): Promise<"box" | "agent" | null> {
  const waiting = [...queue];
  const back: unknown[] = [];
  for await (const { operation, content } of queueChanges(logPath, waiting, from)) {
    if (operation === "popAll") back.push(content);
  }
  const count = (list: readonly unknown[], text: string) => list.filter((other) => other === text).length;
  if (queue.filter(isEditable).every((text) => count(back, text) >= count(queue, text))) return "box";
  return back.length === 0 && !waiting.some(isEditable) ? "agent" : null;
}

/** The key does not take the end of a background task. Of any other tag that is not known. */
export const isEditable = (content: string): boolean => !/^<task-notification>\s*<task-id>[\s\S]*<\/task-notification>\s*$/.test(content);

/** The last line can still be in the writing. */
function parse(line: string): { type?: unknown; operation?: unknown; content?: unknown } {
  try {
    return JSON.parse(line);
  } catch {
    return {};
  }
}
