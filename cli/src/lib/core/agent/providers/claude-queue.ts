import { readLines } from "./output.ts";

/** What waits in the queue of Claude, oldest first. Each change of the queue is a record. */
export async function claudeQueue(logPath: string): Promise<string[]> {
  const queue: string[] = [];
  for await (const line of readLines(logPath)) {
    if (!line.includes('"queue-operation"')) continue;
    const { type, operation, content } = parse(line);
    if (type !== "queue-operation") continue;
    const at = typeof content === "string" ? queue.indexOf(content) : 0;
    if (operation === "enqueue") queue.push(typeof content === "string" ? content : "");
    else if (at !== -1) queue.splice(at, 1);
  }
  return queue;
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
