/** The text goes through the input box, so only the mark tells it from a message of the user. It
 * gives no rights: anybody can type one. -> See:
 * `doc/main/cli/providers.md#messages-between-agents` */

export interface AgentMessage {
  from: string;
  text: string;
}

const MARKED = /<yaco-message from="([\w-]+)">\n((?:(?!<yaco-message\b)[\s\S])*?)\n?<\/yaco-message>((?:\s*\[Image #\d+\])*)\s*/y;

/** A half message with more than the tag can hold words that the user added to it, so it stays theirs. */
const ONLY_TAG = /^<yaco-message from="([\w-]+)">$/;

/** A tag in the text gets a backslash, so the first end tag is always the end, and no part of a text
 * looks like a message of its own. One that has backslashes gets one more, so that the reader knows
 * what to take away. */
export const markAgentMessage = ({ from, text }: AgentMessage): string =>
  `<yaco-message from="${from}">\n${text.replace(/<(\\*\/?yaco-message\b)/g, "<\\$1")}\n</yaco-message>`;

/** One with a tag in it is marked, as any text. */
export const isSlashCommand = (text: string): boolean => /^\/[\w:.-]+(\s|$)/.test(text) && !text.includes("<yaco-message");

/** Codex submits those that waited during a compaction as one. Null when the record holds
 * anything else, such as text of the user before, between or after. */
export function parseAgentMessages(record: string): AgentMessage[] | null {
  const marks = record.trim();
  const cut = ONLY_TAG.exec(marks);
  if (cut) return [{ from: cut[1]!, text: "(incomplete: only the first line of this message arrived)" }];
  const messages: AgentMessage[] = [];
  for (let at = 0; at < marks.length; at = MARKED.lastIndex) {
    MARKED.lastIndex = at;
    const [, from, text, images] = MARKED.exec(marks) ?? [];
    if (from === undefined) return null;
    messages.push({ from, text: `${text!.replace(/<\\(\\*\/?yaco-message\b)/g, "<$1")}${images}`.trim() });
  }
  return messages.length > 0 ? messages : null;
}

interface PeerRecord {
  isMeta?: unknown;
  origin?: { kind?: unknown } | null;
}

/** Claude marks a message of another session as `isMeta`, but it starts a turn as a prompt does. */
export const isPeerRecord = ({ origin }: PeerRecord): boolean => origin?.kind === "peer";

export const isHiddenRecord = (record: PeerRecord): boolean => record.isMeta === true && !isPeerRecord(record);

/** Our mark in a record of the inbox of Claude, which puts words of its own around it. */
export const inboxMessage = (text: string): string | null =>
  /^(?:Another Claude session sent a message:\n)?(<yaco-message from="[\w-]+">\n[\s\S]*\n<\/yaco-message>)(?:\n\nThis came from another Claude session\b[\s\S]*)?$/.exec(text.trim())?.[1] ?? null;

/** The words before the tag are of Claude; a message that comes during a turn does not have them. */
const NOT_OF_USER = /^\s*(?:<task-notification>|(?:Another Claude session sent a message:\s*)?<cross-session-message )/;

export const isUserPrompt = (prompt: string): boolean => !NOT_OF_USER.test(prompt) && parseAgentMessages(inboxMessage(prompt) ?? prompt) === null;
