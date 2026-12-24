/** The mark around a message that one agent sends to another. The text goes through the
 *  input box, so the mark is all that tells it from a message of the user. It gives no
 *  rights: anybody can type one.
 *
 *  -> See: `doc/main/cli/providers.md#messages-between-agents`. */

export interface AgentMessage {
  /** The handle of the sender. */
  from: string;
  text: string;
}

/** The marks of images come after the end tag. */
const MARKED = /<yaco-message from="([\w-]+)">\n([\s\S]*?)\n<\/yaco-message>((?:\s*\[Image #\d+\])*)\s*/y;

/** An end tag in the text gets a backslash, so the first one is always the end. One that
 *  has backslashes gets one more, so that the reader knows what to take away. */
export const markAgentMessage = ({ from, text }: AgentMessage): string =>
  `<yaco-message from="${from}">\n${text.replace(/<(\\*)\/yaco-message>/g, "<\\$1/yaco-message>")}\n</yaco-message>`;

/** The TUI runs it, but only when nothing comes before it. A path is none. */
export const isSlashCommand = (text: string): boolean => /^\/[\w:.-]+(\s|$)/.test(text);

/** The messages in a record: Codex submits those that waited during a compaction as one.
 *  Null when it holds anything else, such as text of the user before, between or after. */
export function parseAgentMessages(record: string): AgentMessage[] | null {
  const marks = record.trim();
  const messages: AgentMessage[] = [];
  for (let at = 0; at < marks.length; at = MARKED.lastIndex) {
    MARKED.lastIndex = at;
    const [, from, text, images] = MARKED.exec(marks) ?? [];
    if (from === undefined) return null;
    messages.push({ from, text: `${text!.replace(/<\\(\\*)\/yaco-message>/g, "<$1/yaco-message>")}${images}`.trim() });
  }
  return messages.length > 0 ? messages : null;
}

/** False for a prompt that says itself who made it: another agent, or the end of a
 *  background task. A timer of Claude looks like the user here, and only its log tells. */
export const isUserPrompt = (prompt: string): boolean =>
  !prompt.trimStart().startsWith("<task-notification>") && parseAgentMessages(prompt) === null;
