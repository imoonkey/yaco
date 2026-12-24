/** One provider log line → the chat items it shows, and what it changes in the context.
 *
 *  All provider differences of the chat transcript end here: `transcript.ts`
 *  and everything above it see one `ChatContent` union. A line that is
 *  malformed, unknown or internal to the provider yields no items.
 *
 *  -> See: `doc/main/cli/providers.md#chat-transcript` for the record tables. */

import { parseAgentMessages } from "../agent-message.ts";
import { stripAnsi } from "../model.ts";
import { formatQuestion, type ClaudeQuestion } from "./output.ts";
import { claudeContext, codexContext, type SessionContext } from "./session-context.ts";
import { diffOf, signedLines, toolText, type Diff } from "./transcript-diff.ts";

export type { Diff } from "./transcript-diff.ts";

export type ToolAction = "run" | "edit" | "read" | "other";

/** `thought` is reasoning that the provider shows. `info` is something beside the
 *  conversation: it starts, ends and answers nothing. */
type TextKind = "user" | "assistant" | "notice" | "recap" | "thought" | "info";

/** A question that does not stop the agent: any message of the user answers it. */
export interface AsyncQuestion {
  title: string;
  options: string[];
}

export type ChatContent =
  | { kind: Exclude<TextKind, "assistant" | "info">; text: string }
  /** `questions` are also in the text. */
  | { kind: "assistant"; text: string; questions?: AsyncQuestion[]; callId?: string }
  /** What the user chose in the terminal. `answers` has the `callId` of the questions. */
  | { kind: "info"; text: string; answers?: string[] }
  /** What another agent sent. It starts a turn, as a message of the user does. */
  | { kind: "agent"; from: string; text: string }
  /** The agent started a subagent. `agentId` is absent when only a later record tells it. */
  | { kind: "subagent"; callId: string; name: string; role?: string; agentId?: string }
  /** What a subagent does from here on. It draws nothing: it changes the row of the subagent.
   *  `callId` is the call that started it, if the record names one. */
  | { kind: "subagent_state"; agentId: string; callId?: string; state: SubagentState; durationMs?: number }
  | { kind: "interrupted" }
  /** The turn before it is over, after `durationMs` of work. */
  | { kind: "turn_end"; durationMs: number }
  | {
      kind: "tool";
      callId: string;
      action: ToolAction;
      name: string;
      summary: string;
      input: string;
      /** The one file of an edit or a read. */
      path?: string;
    }
  | ({ kind: "tool_result"; callId: string; text: string; isError: boolean } & ResultFacts);

export type SubagentState = "running" | "done" | "failed" | "stopped";

/** What a log can say about a result apart from its text. */
interface ResultFacts {
  /** What an edit changed. */
  diff?: Diff;
  exitCode?: number;
  durationMs?: number;
}

/** What a record says about its place: in a log that is a tree, and on the disk. */
export interface LineLink {
  id?: string;
  /** The id of the record that it follows. Absent when it cannot leave a branch: parallel
   *  tool results share parents too, and all of them are in the conversation. */
  parentId?: string;
  /** It is the prompt that starts the first turn. After a rewind to that prompt the log
   *  names the last record as the parent of the new one, as if nothing was left. */
  startsFirstTurn?: true;
  /** Absolute: where the agent worked. Null for a text that does not say it: that is
   *  where the last command before it ran. */
  cwd?: string | null;
}

export interface LineContent extends LineLink {
  /** A copy from the log of the parent, in front of the own records of a subagent. */
  isCopied?: true;
  ts: string | null;
  contents: ChatContent[];
  context: SessionContext;
}

export type LineParser = (line: string) => LineContent;

const SUMMARY_MAX = 160;
/** More of a text is not looked at for its summary: an argument can be an image of megabytes. */
const SUMMARY_SCAN = 10_000;
export const COMPACTED: ChatContent = { kind: "notice", text: "Conversation compacted" };

/** Provider JSON is external input with no schema: optional fields are read as
 *  possibly absent, and a record without a field that an item needs throws
 *  inside `lineParser`, which turns it into "no items". */
type Json = any;

function lineParser(
  contentsOf: (entry: Json) => ChatContent[],
  contextOf: (entry: Json) => SessionContext,
  linkOf: (entry: Json) => LineLink,
): LineParser {
  return (line) => {
    try {
      const entry = JSON.parse(line);
      const ts = typeof entry.timestamp === "string" ? entry.timestamp : null;
      return { ts, ...linkOf(entry), contents: contentsOf(entry), context: contextOf(entry) };
    } catch {
      return NO_CONTENT;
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

function oneLine(raw: string): string {
  const text = stripAnsi(raw.slice(0, SUMMARY_SCAN)).replace(/\s+/g, " ").trim();
  return text.length <= SUMMARY_MAX ? text : `${clip(text, SUMMARY_MAX - 1)}…`;
}

function message(kind: TextKind, text: string): ChatContent[] {
  const trimmed = text.trim();
  return trimmed ? [{ kind, text: trimmed }] : [];
}

/** What came through the input box: from the user, or from another agent. */
function inputText(text: string): ChatContent[] {
  const messages = parseAgentMessages(text);
  return messages ? messages.map((sent) => ({ kind: "agent", ...sent })) : message("user", text);
}

function toolCall(
  callId: Json,
  action: ToolAction,
  name: Json,
  summary: string,
  input: string,
  path?: Json,
): ChatContent {
  return {
    kind: "tool",
    callId: required(callId),
    action,
    name: required(name),
    summary: oneLine(summary),
    input: toolText(input),
    ...(typeof path === "string" && { path }),
  };
}

function toolResult(callId: Json, text: string, isError: boolean, facts: ResultFacts = {}): ChatContent {
  return { kind: "tool_result", callId: required(callId), text: toolText(text), isError, ...facts };
}

function turnEnd(durationMs: Json): ChatContent[] {
  return typeof durationMs === "number" ? [{ kind: "turn_end", durationMs }] : [];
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
  if (text.startsWith("<bash-input>")) return message("user", `! ${tagText(text, "bash-input")}`);
  if (text.startsWith("<bash-stdout>")) {
    return message("notice", stripAnsi([tagText(text, "bash-stdout"), tagText(text, "bash-stderr")].filter(Boolean).join("\n")));
  }
  if (text.startsWith("<task-notification>")) {
    return [...message("notice", unescapeXml(tagText(text, "summary"))), ...claudeSubagentEnd(text)];
  }
  // The TUI wraps a large paste in a tag; the user typed only its contents.
  return inputText(
    text.replace(/<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">/g, "$2"),
  );
}

const SUBAGENT_ENDS = new Map<string, SubagentState>([["completed", "done"], ["failed", "failed"], ["killed", "stopped"], ["stopped", "stopped"]]);

/** Only the notification of a subagent has a summary that starts so. One that waits for its
 *  own background work has the status `completed` too, and goes on later. */
function claudeSubagentEnd(notification: string): ChatContent[] {
  const summary = tagText(notification, "summary");
  // The result is any text, also one with tags.
  const facts = notification.replace(/<result>[\s\S]*<\/result>/, "");
  const state = SUBAGENT_ENDS.get(tagText(facts, "status"));
  if (!summary.startsWith('Agent "') || !state) return [];
  const isWaiting = summary.endsWith("is waiting on its own background work");
  const duration = tagText(facts, "duration_ms");
  return [{
    kind: "subagent_state", agentId: tagText(facts, "task-id"), callId: tagText(facts, "tool-use-id"),
    state: isWaiting ? "running" : state, ...(duration && !isWaiting && { durationMs: Number(duration) }),
  }];
}

/** The result of the call that starts a subagent, wakes one up or stops one. Claude writes no
 *  notification for a stop of one that waits. */
function claudeSubagentState(callId: Json, result: Json): ChatContent[] {
  if (typeof result?.resumedAgentId === "string") return [{ kind: "subagent_state", agentId: result.resumedAgentId, state: "running" }];
  if (result?.task_type === "local_agent" && typeof result.task_id === "string") return [{ kind: "subagent_state", agentId: result.task_id, state: "stopped" }];
  if (typeof result?.agentId !== "string") return [];
  const state = result.status === "async_launched" ? "running" : "done";
  const { totalDurationMs: durationMs } = result;
  return [{ kind: "subagent_state", agentId: result.agentId, callId, state, ...(typeof durationMs === "number" && { durationMs }) }];
}

function subagent(callId: Json, name: Json, role: Json, agentId?: Json): ChatContent {
  return {
    kind: "subagent", callId: required(callId), name: oneLine(required(name)),
    ...(typeof role === "string" && { role }), ...(agentId !== undefined && { agentId: required(agentId) }),
  };
}

function claudeToolUse(block: Json): ChatContent[] {
  const { id, name, input } = block;
  // `Task` is the old name.
  if ((name === "Agent" || name === "Task") && typeof input?.prompt === "string") return [subagent(id, input.description ?? input.prompt, input.subagent_type)];
  const call = toolCall(
    id,
    CLAUDE_ACTIONS.get(name) ?? "other",
    name,
    fieldSummary(input),
    name === "Bash" ? String(input?.command ?? "") : fieldLines(input),
    input?.file_path ?? input?.notebook_path,
  );
  if (name !== "AskUserQuestion" || !Array.isArray(input?.questions)) return [call];
  return [...message("assistant", formatQuestion(input.questions as ClaudeQuestion[])), call];
}

/** The hunks of an edit. A new file has none: its content is the input of the call. */
function claudeDiff(patch: Json): ResultFacts {
  if (!Array.isArray(patch) || patch.length === 0) return {};
  return {
    diff: diffOf(patch.flatMap((h) => [`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, ...h.lines])),
  };
}

/** The part of the banner that is for a person: which lines of which file. The rest
 *  tells the model what to do. */
function truncatedRead(banner: string): ChatContent[] {
  return message("info", banner.replace(/^\[|\]$/g, "").split(/ \(\d|\. Call /)[0]!);
}

function claudeToolResult(block: Json, toolUseResult: Json): ChatContent {
  const text = blockText(block.content);
  const isError = block.is_error === true;
  // The first line of a command that ran and failed. Other errors say why it did not run.
  const exitCode = isError ? /^Exit code (\d+)(?:\n|$)/.exec(text)?.[1] : undefined;
  return toolResult(block.tool_use_id, text, isError, {
    ...claudeDiff(toolUseResult?.structuredPatch),
    ...(exitCode && { exitCode: Number(exitCode) }),
  });
}

/** A message of the `SendMessage` tool of another Claude session, or null. The text of the
 *  record also tells the model how to treat it; `origin` has the message alone. */
function claudePeerMessage(origin: Json): ChatContent[] | null {
  return origin?.kind === "peer" ? [{ kind: "agent", from: required(origin.name), text: required(origin.body).trim() }] : null;
}

function claudeAttachment(attachment: Json): ChatContent[] {
  switch (attachment?.type) {
    case "queued_command":
      return claudePeerMessage(attachment.origin) ?? (attachment.isMeta ? [] : claudeUserText(userText(attachment.prompt)));
    case "read_truncation_notice":
      return truncatedRead(required(attachment.banner));
    default:
      return [];
  }
}

function claudeSystem(e: Json): ChatContent[] {
  switch (e.subtype) {
    case "away_summary":
      return message("recap", blockText(e.content));
    case "local_command":
      return claudeUserText(blockText(e.content));
    case "informational":
      return message("info", stripAnsi(blockText(e.content)));
    case "scheduled_task_fire":
      return message("notice", blockText(e.content));
    case "turn_duration":
      return turnEnd(e.durationMs);
    default:
      return [];
  }
}

function claudeLink(e: Json): LineLink {
  if (typeof e.uuid !== "string") return {};
  if (e.type === "assistant") return { id: e.uuid, ...(typeof e.cwd === "string" && { cwd: e.cwd }) };
  const content = e.message?.content;
  const canLeave = e.type === "system" || e.type === "attachment"
    || (e.type === "user" && !(Array.isArray(content) && content.some((b) => b?.type === "tool_result")));
  // A compaction starts a new tree, and names the record that it follows elsewhere.
  const parentId = e.parentUuid ?? e.logicalParentUuid;
  const { promptIndex, turnIndex } = e.turnPosition ?? {};
  return {
    id: e.uuid,
    ...(canLeave && typeof parentId === "string" && { parentId }),
    ...(canLeave && !e.isCompactSummary && promptIndex === 1 && turnIndex === 1 && { startsFirstTurn: true }),
  };
}

function claudeContents(e: Json): ChatContent[] {
  // Before the `isMeta` test: some of these records carry that flag.
  if (e.type === "system" && e.subtype === "compact_boundary") return [COMPACTED];
  const peer = e.type === "user" ? claudePeerMessage(e.origin) : null;
  if (peer) return peer;
  if (e.isMeta || e.isCompactSummary) return [];
  const content = e.message?.content;
  switch (e.type) {
    case "user": {
      const results = Array.isArray(content) ? content.filter((b) => b?.type === "tool_result") : [];
      const typed = Array.isArray(content) ? content.filter((b) => b?.type !== "tool_result") : content;
      return [
        // `toolUseResult` is of the record, and a record with an edit has one result.
        ...results.flatMap((b) => [claudeToolResult(b, e.toolUseResult), ...claudeSubagentState(b.tool_use_id, e.toolUseResult)]),
        ...claudeUserText(userText(typed)),
      ];
    }
    case "assistant":
      return (Array.isArray(content) ? content : []).flatMap((block: Json) => {
        if (block?.type === "text") return message(e.isApiErrorMessage ? "notice" : "assistant", block.text);
        if (block?.type === "tool_use") return claudeToolUse(block);
        // An update is what the terminal shows between tool calls ("· summary").
        if (block?.type === "thinking") {
          return message(e.thinkingDisplay === "updates" ? "assistant" : "thought", block.thinking ?? "");
        }
        return [];
      });
    case "attachment":
      return claudeAttachment(e.attachment);
    case "system":
      return claudeSystem(e);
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

/** Codex gives a path as it is or as a `file:` URL. */
function localPath(path: string): string {
  return path.startsWith("file://") ? decodeURIComponent(new URL(path).pathname) : path;
}

/** The changes of all files, each under a heading. An added or a deleted file has its
 *  content in place of hunks. */
function codexFileChange(item: Json): ChatContent[] {
  const changes = Object.entries<Json>(item.changes ?? {}).map(([path, change]) => ({ ...change, path: localPath(path) }));
  const names = changes.map(({ path }) => path.slice(path.lastIndexOf("/") + 1));
  const lines = changes.flatMap(({ type, path, move_path: target, unified_diff: hunks, content }) => [
    `${type} ${target ? `${path} → ${localPath(target)}` : path}`,
    ...(typeof hunks === "string"
      ? signedLines(hunks, "")
      : signedLines(content ?? "", type === "delete" ? "-" : "+")),
  ]);
  const only = changes.length === 1 ? changes[0]! : null;
  return [
    toolCall(item.id, "edit", "Edit", names.join(", "), "", only && localPath(only.move_path ?? only.path)),
    toolResult(item.id, [item.stdout, item.stderr].filter(Boolean).join("\n"), item.status !== "completed", { diff: diffOf(lines) }),
  ];
}

function codexCommandRun(item: Json): ChatContent[] {
  const command = codexCommand(item.command);
  const { exit_code: exitCode, duration } = item;
  return [
    toolCall(item.id, "run", "Shell", command, command),
    // A declined command has no output, exit code or duration: its status says why.
    toolResult(item.id, item.aggregated_output ?? item.status ?? "", exitCode !== 0, {
      ...(typeof exitCode === "number" && { exitCode }),
      ...(duration && { durationMs: Math.round(duration.secs * 1000 + duration.nanos / 1e6) }),
    }),
  ];
}

const CODEX_SUBAGENT_STATES = new Map<string, SubagentState>([["completed", "done"], ["interrupted", "stopped"], ["interacted", "running"]]);

/** `interacted` is a message to the subagent: one that ended goes on. */
function codexSubAgent({ id, kind, agent_path: path, agent_thread_id: agentId }: Json): ChatContent[] {
  if (kind === "started") return [subagent(id, codexSubagentName(path), undefined, agentId), { kind: "subagent_state", agentId, callId: id, state: "running" }];
  const state = CODEX_SUBAGENT_STATES.get(kind);
  if (state) return [{ kind: "subagent_state", agentId: required(agentId), state }];
  return message("info", `Subagent ${codexSubagentName(path)} ${required(kind)}`);
}

/** `/root/walls` → `walls`. */
export const codexSubagentName = (path: Json): string => required(path).split("/").at(-1)!;

const QUESTION_REPLY = /^<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>$/;

/** The answers in `text`, or none when a user typed something that only looks like them.
 *  The id of a question is `["request_user_input_async", <call id>, <index>]`. */
function codexAnswers(text: string): { callId: string; answer: string }[] {
  const json = QUESTION_REPLY.exec(text.trim())?.[1];
  if (json === undefined) return [];
  try {
    return (JSON.parse(json) as Json[]).map((reply) => ({ callId: required(JSON.parse(reply.questionItemId)[1]), answer: required(reply.answer) }));
  } catch {
    return [];
  }
}

function codexUserText(text: string): ChatContent[] {
  const answers = codexAnswers(text);
  return answers.length > 0
    ? [{ kind: "info", text: answers.map(({ answer }) => `Answered: ${answer}`).join("\n"), answers: answers.map(({ callId }) => callId) }]
    : inputText(text);
}

/** The questions of `request_user_input_async`. Null options: only free text. */
function codexAgentText({ id, content, questions }: Json): ChatContent[] {
  const text = blockText(content).trim();
  if (!text || !Array.isArray(questions) || questions.length === 0) return message("assistant", text);
  return [{
    kind: "assistant",
    text,
    questions: questions.map(({ title, options }) => ({ title: required(title), options: (options ?? []).map(required) })),
    callId: required(id),
  }];
}

function codexMcpCall(item: Json): ChatContent[] {
  const call = toolCall(
    item.id, "other", `${required(item.server)}.${required(item.tool)}`, fieldSummary(item.arguments), fieldLines(item.arguments),
  );
  if (item.error) return [call, toolResult(item.id, item.error.message ?? fieldText(item.error), true)];
  return [call, toolResult(item.id, blockText(item.result?.content), item.status === "failed" || item.result?.isError === true)];
}

/** A built-in extension: its `kind` names it, its other fields are arguments. `result` is
 *  the data of a picture. */
function codexExtension(item: Json): ChatContent[] {
  const { type: _type, id, kind, results, result: _result, ...input } = item;
  const call = toolCall(id, "other", kind, fieldSummary({ ...input, query: input.query || undefined }), fieldLines(input));
  const text = (Array.isArray(results) ? results : [])
    .map((r) => [r.title, r.url, r.snippet].filter(Boolean).join("\n")).join("\n\n");
  return [call, toolResult(id, text, input.status === "failed")];
}

function codexCollabCall(item: Json): ChatContent[] {
  const { type: _type, id, tool, status, agents_states: states, ...input } = item;
  const call = toolCall(id, "other", tool, input.prompt ?? "", fieldLines(input));
  return [call, toolResult(id, fieldLines(states), status === "failed")];
}

/** Codex logs a call when it is complete, so each one has a result, if only an empty one. */
function codexItem(item: Json): ChatContent[] {
  switch (item?.type) {
    case "UserMessage":
      return codexUserText(userText(item.content));
    case "AgentMessage":
      return codexAgentText(item);
    case "Plan":
      return message("assistant", item.text);
    case "Reasoning":
      return message("thought", (item.summary_text ?? []).join("\n\n"));
    case "CommandExecution":
      return codexCommandRun(item);
    case "FileChange":
      return codexFileChange(item);
    case "McpToolCall":
      return codexMcpCall(item);
    case "Extension":
      return codexExtension(item);
    case "ImageView": {
      const path = localPath(item.path);
      return [toolCall(item.id, "read", "View image", path, path, path), toolResult(item.id, "", false)];
    }
    case "SubAgentActivity":
      return codexSubAgent(item);
    case "CollabAgentToolCall":
      return codexCollabCall(item);
    case "ContextCompaction":
      return [COMPACTED];
    default:
      return message("info", `Not shown: ${required(item?.type)}`);
  }
}

/** Codex before 0.147 logged an item as an event of its own, with the fields of the item. */
const CODEX_OLD_ITEMS = new Map<string, object>([
  ["user_message", { type: "UserMessage" }],
  ["agent_message", { type: "AgentMessage" }],
  ["exec_command_end", { type: "CommandExecution" }],
  ["patch_apply_end", { type: "FileChange" }],
  ["web_search_end", { type: "Extension", kind: "web.search" }],
  ["context_compacted", { type: "ContextCompaction" }],
]);

/** The item that a record completes, if any. */
function codexItemOf({ type, payload }: Json): Json {
  if (type !== "event_msg") return undefined;
  if (payload?.type === "item_completed") return payload.item;
  const old = CODEX_OLD_ITEMS.get(payload?.type);
  if (!old) return undefined;
  const { call_id: id, message: content, ...fields } = payload;
  return { ...fields, content, ...old, id };
}

function codexContents(e: Json): ChatContent[] {
  if (e.type !== "event_msg") return [];
  const payload = e.payload;
  const item = codexItemOf(e);
  if (item) return codexItem(item);
  switch (payload?.type) {
    case "task_complete":
      return turnEnd(payload.duration_ms);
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

const CODEX_TEXTS = new Set(["AgentMessage", "Plan", "Reasoning"]);

function codexLink(e: Json): LineLink {
  const item = codexItemOf(e);
  if (CODEX_TEXTS.has(item?.type)) return { cwd: null };
  return item?.type === "CommandExecution" && typeof item.cwd === "string" ? { cwd: localPath(item.cwd) } : {};
}

const NO_CONTENT: LineContent = { ts: null, contents: [], context: {} };

/** Every record, also those of a subagent: its own log has no others. */
export const parseClaudeSubagentLine: LineParser = lineParser(claudeContents, claudeContext, claudeLink);
/** Old versions of Claude wrote its subagents into the log of the session. */
export const parseClaudeLine: LineParser = lineParser(
  (e) => (e.isSidechain ? [] : claudeContents(e)), claudeContext, (e) => (e.isSidechain ? {} : claudeLink(e)),
);
export const parseCodexLine: LineParser = lineParser(codexContents, codexContext, codexLink);

/** The log of a subagent starts with records of its parent, up to the one numbered `start`. */
export const codexSubagentParser = (start: number): LineParser => (line) => {
  const ordinal = Number(/"ordinal":(\d+)/.exec(line.slice(0, 200))?.[1] ?? Infinity);
  return ordinal < start ? { ...NO_CONTENT, isCopied: true } : parseCodexLine(line);
};
