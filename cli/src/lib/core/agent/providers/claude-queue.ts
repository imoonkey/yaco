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

/** Messages of a machine, such as the end of a task, start with a tag. The key does not take them. */
export const isEditable = (content: string): boolean => !content.trimStart().startsWith("<");

/** The last line can still be in the writing. */
function parse(line: string): { type?: unknown; operation?: unknown; content?: unknown } {
  try {
    return JSON.parse(line);
  } catch {
    return {};
  }
}
