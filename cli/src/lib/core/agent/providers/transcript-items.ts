/** One provider log line → the chat items it shows.
 *
 *  All provider differences of the chat transcript end here: `transcript.ts`
 *  and everything above it see one `ChatContent` union. A line that is
 *  malformed, unknown or internal to the provider yields no items.
 *
 *  -> See: `doc/main/cli/providers.md#chat-transcript` for the record tables. */

import { stripAnsi } from "../model.ts";
import { formatQuestion, type ClaudeQuestion } from "./output.ts";

export type ToolAction = "run" | "edit" | "read" | "other";

export type ChatContent =
  | { kind: "user" | "assistant" | "notice" | "recap"; text: string }
  | { kind: "interrupted" }
  | {
      kind: "tool";
      callId: string;
      action: ToolAction;
      name: string;
      summary: string;
      input: string;
    }
  | { kind: "tool_result"; callId: string; text: string; isError: boolean };

export interface LineContent {
  ts: string | null;
  contents: ChatContent[];
}

export type LineParser = (line: string) => LineContent;

const TOOL_TEXT_MAX = 4000;
const SUMMARY_MAX = 160;
const COMPACTED: ChatContent = { kind: "notice", text: "Conversation compacted" };

/** Provider JSON is external input with no schema: optional fields are read as
 *  possibly absent, and a record without a field that an item needs throws
 *  inside `lineParser`, which turns it into "no items". */
type Json = any;

function lineParser(contentsOf: (entry: Json) => ChatContent[]): LineParser {
  return (line) => {
    try {
      const entry = JSON.parse(line);
      const ts = typeof entry.timestamp === "string" ? entry.timestamp : null;
      return { ts, contents: contentsOf(entry) };
    } catch {
      return { ts: null, contents: [] };
    }
  };
}

/** A field that an item cannot be without. */
function required(value: Json): string {
  if (typeof value !== "string") throw new TypeError("required field is not a string");
  return value;
}

// -- Shared text rules --

/** `text.slice(0, max)` that never leaves half of a surrogate pair. */
function clip(text: string, max: number): string {
  return text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
}

function toolText(raw: string): string {
  const text = stripAnsi(raw);
  if (text.length <= TOOL_TEXT_MAX) return text;
  const kept = clip(text, TOOL_TEXT_MAX);
  return `${kept}\n… [${text.length - kept.length} more characters]`;
}

function oneLine(raw: string): string {
  const text = stripAnsi(raw).replace(/\s+/g, " ").trim();
  return text.length <= SUMMARY_MAX ? text : `${clip(text, SUMMARY_MAX - 1)}…`;
}

function message(kind: "user" | "assistant" | "notice" | "recap", text: string): ChatContent[] {
  const trimmed = text.trim();
  return trimmed ? [{ kind, text: trimmed }] : [];
}

function toolCall(
  callId: Json,
  action: ToolAction,
  name: Json,
  summary: string,
  input: string,
): ChatContent {
  return {
    kind: "tool",
    callId: required(callId),
    action,
    name: required(name),
    summary: oneLine(summary),
    input: toolText(input),
  };
}

function toolResult(callId: Json, text: string, isError: boolean): ChatContent {
  return { kind: "tool_result", callId: required(callId), text: toolText(text), isError };
}

/** Text of a content value: a string, or blocks of which only text has any. A
 *  picture or document becomes a placeholder, any other block nothing. */
function blockText(content: Json): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (typeof block?.text === "string") return block.text;
      if (block?.type === "tool_reference") return block.tool_name ?? "";
      const placeholder = /image|document/.exec(block?.type ?? "");
      return placeholder ? `[${placeholder[0]}]` : "";
    })
    .filter(Boolean)
    .join("\n");
}

function present(fields: Json): [string, Json][] {
  return Object.entries(fields ?? {}).filter(([, value]) => value !== null && value !== undefined);
}

function fieldText(value: Json): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** The text of a user message. For an image, both TUIs put a mark in the text itself. */
function userText(content: Json): string {
  const text = blockText(content);
  if (!Array.isArray(content) || !/\[Image #\d+\]/.test(text)) return text;
  return blockText(content.filter((block) => !/image/.test(block?.type ?? "")));
}

/** Tool arguments as `name: value` lines, strings verbatim — JSON would show a
 *  multi-line argument as one line of escapes. */
function fieldLines(fields: Json): string {
  return present(fields).map(([name, value]) => `${name}: ${fieldText(value)}`).join("\n");
}

const SUMMARY_FIELDS = [
  "command", "file_path", "notebook_path", "pattern", "query", "url", "description", "skill", "prompt",
];

/** The one argument that says what a call is about, else all of them. */
function fieldSummary(fields: Json): string {
  const values = new Map(present(fields));
  const name = SUMMARY_FIELDS.find((field) => values.has(field));
  return name === undefined ? fieldLines(fields) : fieldText(values.get(name));
}

// -- Claude --

const CLAUDE_ACTIONS = new Map<string, ToolAction>([
  ["Bash", "run"],
  ["Edit", "edit"],
  ["MultiEdit", "edit"],
  ["Write", "edit"],
  ["NotebookEdit", "edit"],
  ["Read", "read"],
  ["Grep", "read"],
  ["Glob", "read"],
]);

function tagText(text: string, tag: string): string {
  return new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text)?.[1]?.trim() ?? "";
}

function unescapeXml(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** Text that Claude logs in the user's place: what the user typed, or one of
 *  the tagged forms the TUI writes for commands and background tasks. */
function claudeUserText(raw: string): ChatContent[] {
  const text = raw.trim();
  if (text.startsWith("[Request interrupted by user")) return [{ kind: "interrupted" }];
  if (/^<command-(name|message)>/.test(text)) {
    return message("user", `${tagText(text, "command-name")} ${tagText(text, "command-args")}`);
  }
  if (text.startsWith("<local-command-stdout>")) {
    return message("notice", stripAnsi(tagText(text, "local-command-stdout")));
  }
  if (text.startsWith("<task-notification>")) {
    return message("notice", unescapeXml(tagText(text, "summary")));
  }
  // The TUI wraps a large paste in a tag; the user typed only its contents.
  return message(
    "user",
    text.replace(/<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">/g, "$2"),
  );
}

function claudeToolUse(block: Json): ChatContent[] {
  const { id, name, input } = block;
  const call = toolCall(
    id,
    CLAUDE_ACTIONS.get(name) ?? "other",
    name,
    fieldSummary(input),
    name === "Bash" ? String(input?.command ?? "") : fieldLines(input),
  );
  if (name !== "AskUserQuestion" || !Array.isArray(input?.questions)) return [call];
  return [...message("assistant", formatQuestion(input.questions as ClaudeQuestion[])), call];
}

function claudeContents(e: Json): ChatContent[] {
  if (e.isSidechain) return [];
  // Before the `isMeta` test: some of these records carry that flag.
  if (e.type === "system" && e.subtype === "compact_boundary") return [COMPACTED];
  if (e.isMeta || e.isCompactSummary) return [];
  const content = e.message?.content;
  switch (e.type) {
    case "user": {
      const results = Array.isArray(content) ? content.filter((b) => b?.type === "tool_result") : [];
      const typed = Array.isArray(content) ? content.filter((b) => b?.type !== "tool_result") : content;
      return [
        ...results.map((b) => toolResult(b.tool_use_id, blockText(b.content), b.is_error === true)),
        ...claudeUserText(userText(typed)),
      ];
    }
    case "assistant":
      return (Array.isArray(content) ? content : []).flatMap((block: Json) => {
        if (block?.type === "text") return message("assistant", block.text);
        if (block?.type === "tool_use") return claudeToolUse(block);
        // What the terminal shows between tool calls ("· summary"). Other thinking
        // is hidden there too.
        if (block?.type === "thinking" && e.thinkingDisplay === "updates") return message("assistant", block.thinking ?? "");
        return [];
      });
    case "attachment":
      if (e.attachment?.type !== "queued_command" || e.attachment.isMeta) return [];
      return claudeUserText(userText(e.attachment.prompt));
    case "system":
      if (e.subtype === "away_summary") return message("recap", blockText(e.content));
      return e.subtype === "local_command" ? claudeUserText(blockText(e.content)) : [];
    default:
      return [];
  }
}

// -- Codex --

function codexCommand(command: Json): string {
  const argv = (command as Json[]).map(required);
  required(argv[0]);
  const isShell = argv.length === 3 && /(^|\/)(ba|da|z)?sh$/.test(argv[0]!) && /^-l?c$/.test(argv[1]!);
  return isShell ? argv[2]! : argv.join(" ");
}

function codexFileChange(item: Json): ChatContent[] {
  const changes: [string, Json][] = Object.entries(item.changes ?? {});
  const names = changes.map(([path]) => path.slice(path.lastIndexOf("/") + 1));
  const diffs = changes.map(([path, change]) => {
    const target = change.move_path ? `${path} → ${change.move_path}` : path;
    return `${change.type} ${target}\n${change.unified_diff ?? change.content ?? ""}`;
  });
  return [
    toolCall(item.id, "edit", "Edit", names.join(", "), diffs.join("\n")),
    toolResult(item.id, item.stdout || item.stderr || "", item.status !== "completed"),
  ];
}

function codexMcpCall(item: Json): ChatContent[] {
  const call = toolCall(
    item.id, "other", `${required(item.server)}.${required(item.tool)}`, fieldSummary(item.arguments), fieldLines(item.arguments),
  );
  if (item.error) return [call, toolResult(item.id, item.error.message ?? fieldText(item.error), true)];
  if (!item.result) return [call];
  return [call, toolResult(item.id, blockText(item.result.content), item.result.isError === true)];
}

/** A built-in extension: its `kind` names it, its other fields are arguments. */
function codexExtension(item: Json): ChatContent[] {
  const { type: _type, id, kind, results, ...input } = item;
  const call = toolCall(id, "other", kind, input.query || fieldSummary(input), fieldLines(input));
  if (!Array.isArray(results)) return [call];
  const text = results.map((r) => [r.title, r.url, r.snippet].filter(Boolean).join("\n")).join("\n\n");
  return [call, toolResult(id, text, false)];
}

function codexCollabCall(item: Json): ChatContent[] {
  const { type: _type, id, tool, status, agents_states: states, ...input } = item;
  const call = toolCall(id, "other", tool, input.prompt ?? "", fieldLines(input));
  if (present(states).length === 0) return [call];
  return [call, toolResult(id, fieldLines(states), status === "failed")];
}

function codexItem(item: Json): ChatContent[] {
  switch (item?.type) {
    case "UserMessage":
      return message("user", userText(item.content));
    case "AgentMessage":
      return message("assistant", blockText(item.content));
    case "CommandExecution": {
      const command = codexCommand(item.command);
      return [
        toolCall(item.id, "run", "Shell", command, command),
        toolResult(item.id, item.aggregated_output ?? "", item.exit_code !== 0),
      ];
    }
    case "FileChange":
      return codexFileChange(item);
    case "McpToolCall":
      return codexMcpCall(item);
    case "Extension":
      return codexExtension(item);
    case "ImageView":
      return [toolCall(item.id, "read", "View image", item.path, item.path)];
    case "CollabAgentToolCall":
      return codexCollabCall(item);
    case "ContextCompaction":
      return [COMPACTED];
    default:
      return [];
  }
}

function codexContents(e: Json): ChatContent[] {
  if (e.type !== "event_msg") return [];
  const payload = e.payload;
  switch (payload?.type) {
    case "item_completed":
      return codexItem(payload.item);
    case "turn_aborted":
      return payload.reason === "interrupted"
        ? [{ kind: "interrupted" }]
        : message("notice", `Turn stopped: ${payload.reason}`);
    case "error":
      return message("notice", payload.message);
    default:
      return [];
  }
}

export const parseClaudeLine: LineParser = lineParser(claudeContents);
export const parseCodexLine: LineParser = lineParser(codexContents);
