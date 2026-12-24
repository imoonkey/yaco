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

const MARKED = /^<yaco-message from="([\w-]+)">\n([\s\S]*)\n<\/yaco-message>((?:\s*\[Image #\d+\])*)$/;
/** Codex submits the messages that waited during a compaction as one. */
const BETWEEN = /(?<=\n<\/yaco-message>)\s+(?=<yaco-message from="[\w-]+">\n)/;

export const markAgentMessage = ({ from, text }: AgentMessage): string =>
  `<yaco-message from="${from}">\n${text}\n</yaco-message>`;

/** The TUI runs it, but only when nothing comes before it. A path is none. */
export const isSlashCommand = (text: string): boolean => /^\/[\w:.-]+(\s|$)/.test(text);

/** The messages in a record, or null when it holds anything else: a mark that somebody
 *  quotes in a text is part of that text. The marks of images come after the end tag. */
export function parseAgentMessages(record: string): AgentMessage[] | null {
  const messages = record.trim().split(BETWEEN).map((part) => {
    const [, from, text, images] = MARKED.exec(part) ?? [];
    return from === undefined ? null : { from, text: `${text}${images}`.trim() };
  });
  return messages.every((message) => message !== null) ? messages : null;
}
