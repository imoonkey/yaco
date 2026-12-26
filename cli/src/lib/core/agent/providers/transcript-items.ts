/** -> See: `doc/main/cli/providers.md#chat-transcript` */

import { inboxMessage, parseAgentMessages } from "../agent-message.ts";
import { stripAnsi } from "../model.ts";
import { commandSummary } from "./command-summary.ts";
import { questionTexts, type ClaudeQuestion } from "./output.ts";
import { claudeContext, codexContext, type SessionContext } from "./session-context.ts";
import { diffOf, diffOfFiles, signedLines, toolText, type Clipped, type Diff } from "./transcript-diff.ts";

export type { Diff } from "./transcript-diff.ts";

export type ToolAction = "run" | "edit" | "read" | "other";

type TextKind = "user" | "assistant" | "notice" | "recap" | "thought" | "info";

export interface AsyncQuestion {
  title: string;
  options: string[];
}

export type ChatContent =
  | { kind: Exclude<TextKind, "user" | "assistant" | "info" | "notice">; text: string }
  /** `images`: how many pictures of it `readChatImage` can give. */
  | { kind: "user"; text: string; images?: number }
  /** `isError`: the provider stopped the turn, for example at a usage limit. `finished`: the `callId`
   * of the subagent of which the text says no more than that it is done. */
  | { kind: "notice"; text: string; isError?: true; finished?: string }
  /** `asks`: the call of a dialog with these questions. */
  | { kind: "assistant"; text: string; questions?: AsyncQuestion[]; callId?: string; asks?: string; isPlan?: true }
  | { kind: "info"; text: string; answers?: string[] }
  | { kind: "agent"; from: string; text: string }
  | { kind: "subagent"; callId: string; name: string; role?: string; agentId?: string }
  /** A message that waited and is in the input box again. It draws nothing. */
  | { kind: "taken_back"; text: string }
  | SubagentStateContent
  | { kind: "interrupted" }
  /** In tokens. The notice of the compaction comes after it, for a `/compact` in a later record. */
  | { kind: "compact_sizes"; before: number; after: number }
  | { kind: "turn_end"; durationMs: number }
  /** What the calls before it showed the agent of Codex, in one: no record says which is of which file. */
  | { kind: "pictures"; images: number }
  | {
      kind: "tool";
      callId: string;
      action: ToolAction;
      name: string;
      summary: string;
      /** The summary is the agent's own words for what the command does. */
      isDescribed?: true;
      /** It goes on after its result. */
      isBackground?: true;
      input: string;
      /** The input. */
      isCut?: true;
      path?: string;
    }
  | ({ kind: "tool_result"; callId: string; isError: boolean } & Clipped & ResultFacts);

interface SubagentStateContent {
  kind: "subagent_state";
  agentId: string;
  callId?: string;
  state: SubagentState;
  durationMs?: number;
}

export type SubagentState = "running" | "done" | "failed" | "stopped";

interface ResultFacts {
  /** How many pictures of it `readChatImage` can give. */
  images?: number;
  diff?: Diff;
  exitCode?: number;
  durationMs?: number;
}

export interface LineLink {
  id?: string;
  /** Absent when the record cannot leave a branch: parallel tool results share parents too. */
  parentId?: string;
  /** After a rewind to that prompt, the log names the last record as the parent of the new one. */
  startsFirstTurn?: true;
  cwd?: string | null;
}

export interface LineContent extends LineLink {
  isCopied?: true;
  ts: string | null;
  contents: ChatContent[];
  context: SessionContext;
}

export type LineParser = (line: string) => LineContent;

const SUMMARY_MAX = 160;
/** An argument can be an image of megabytes. */
const SUMMARY_SCAN = 10_000;
export const COMPACTED: ChatContent = { kind: "notice", text: "Conversation compacted" };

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

function required(value: Json): string {
  if (typeof value !== "string") throw new TypeError("required field is not a string");
  return value;
}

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

const errorNotice = (text: string): ChatContent[] => message("notice", text).map((item) => ({ ...item, isError: true }) as ChatContent);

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
  const { text, isCut } = toolText(input);
  return {
    kind: "tool",
    callId: required(callId),
    action,
    name: required(name),
    summary: oneLine(summary),
    input: text,
    ...(isCut && { isCut }),
    ...(typeof path === "string" && { path }),
  };
}

function toolResult(callId: Json, text: string, isError: boolean, facts: ResultFacts = {}): ChatContent {
  return { kind: "tool_result", callId: required(callId), ...toolText(text), isError, ...facts };
}

function turnEnd(durationMs: Json): ChatContent[] {
  return typeof durationMs === "number" ? [{ kind: "turn_end", durationMs }] : [];
}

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

function userText(content: Json): string {
  const text = blockText(content);
  if (!Array.isArray(content) || !/\[Image #\d+\]/.test(text)) return text;
  return blockText(content.filter((block) => !/image/.test(block?.type ?? "")));
}

function withImages(items: ChatContent[], images: number): ChatContent[] {
  const first = items.findIndex(({ kind }) => kind === "user");
  return images === 0 ? items : items.map((item, i) => (i === first ? { ...item, images } as ChatContent : item));
}

const blocksOf = (content: Json): Json[] => (Array.isArray(content) ? content : []);

const claudePictures = (content: Json): string[] =>
  blocksOf(content).flatMap((block) => (block?.type === "image" && typeof block.source?.data === "string" ? [block.source.data] : []));

const claudePromptImages = (e: Json): string[] => claudePictures(e?.type === "attachment" ? e.attachment?.prompt : e?.message?.content);

const claudeResults = (content: Json): Json[] => blocksOf(content).filter((block) => block?.type === "tool_result");

/** Of the prompt, or else of the only result in the record. */
export function claudeImages(e: Json): string[] {
  const ofPrompt = claudePromptImages(e);
  const results = claudeResults(e?.message?.content);
  return ofPrompt.length > 0 || results.length !== 1 ? ofPrompt : claudePictures(results[0].content);
}

const DATA_URL = /^data:image\/[\w.+-]+;base64,/;

/** Of a message to the model, or of the output of a call. */
export const codexImages = (e: Json): string[] =>
  blocksOf(e?.type !== "response_item" ? null : e.payload?.role === "user" ? e.payload.content : e.payload?.output)
    .flatMap((block) => (block?.type === "input_image" && DATA_URL.test(block.image_url) ? [block.image_url.replace(DATA_URL, "")] : []));

function fieldLines(fields: Json): string {
  return present(fields).map(([name, value]) => `${name}: ${fieldText(value)}`).join("\n");
}

const SUMMARY_FIELDS = [
  "command", "pattern", "query", "url", "description", "skill", "prompt",
];

function fieldSummary(fields: Json): string {
  const values = new Map(present(fields));
  const name = SUMMARY_FIELDS.find((field) => values.has(field));
  return name === undefined ? fieldLines(fields) : fieldText(values.get(name));
}

const CLAUDE_ACTIONS = new Map<string, ToolAction>([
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
    const end = claudeSubagentEnd(text);
    const finished = end?.state === "done" ? end.callId : undefined;
    const notice = message("notice", unescapeXml(tagText(text, "summary"))).map((item) => ({ ...item, ...(finished && { finished }) }) as ChatContent);
    return end ? [...notice, end] : notice;
  }
  return inputText(
    text.replace(/<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">/g, "$2"),
  );
}

const SUBAGENT_ENDS = new Map<string, SubagentState>([["completed", "done"], ["failed", "failed"], ["killed", "stopped"], ["stopped", "stopped"]]);

/** Only the notification of a subagent has a summary that starts so. One that waits for its own
 * background work also has the status `completed`, and goes on later. */
function claudeSubagentEnd(notification: string): SubagentStateContent | null {
  const summary = tagText(notification, "summary");
  // The result is any text, also one with tags.
  const facts = notification.replace(/<result>[\s\S]*<\/result>/, "");
  const state = SUBAGENT_ENDS.get(tagText(facts, "status"));
  if (!summary.startsWith('Agent "') || !state) return null;
  const isWaiting = summary.endsWith("is waiting on its own background work");
  const duration = tagText(facts, "duration_ms");
  return {
    kind: "subagent_state", agentId: tagText(facts, "task-id"), callId: tagText(facts, "tool-use-id"),
    state: isWaiting ? "running" : state, ...(duration && !isWaiting && { durationMs: Number(duration) }),
  };
}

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

const dialogText = (text: string, facts: { asks: string } | { isPlan: true }): ChatContent[] =>
  message("assistant", text).map((item) => ({ ...item, ...facts }) as ChatContent);

function claudeToolUse(block: Json): ChatContent[] {
  const { id, name, input } = block;
  if ((name === "Agent" || name === "Task") && typeof input?.prompt === "string") return [subagent(id, input.description ?? input.prompt, input.subagent_type)];
  if (name === "AskUserQuestion" && Array.isArray(input?.questions)) {
    return dialogText(questionTexts(input.questions as ClaudeQuestion[]).join("\n\n"), { asks: required(id) });
  }
  if (name === "ExitPlanMode" && typeof input?.plan === "string") return dialogText(input.plan, { isPlan: true });
  if (name === "Bash") {
    const { command = "", description, run_in_background: isBackground } = input ?? {};
    const call = toolCall(id, "run", name, description || commandSummary(String(command)), String(command));
    return [{ ...call, ...(description && { isDescribed: true }), ...(isBackground === true && { isBackground }) } as ChatContent];
  }
  const { file_path: file, notebook_path: path = file, ...rest } = input ?? {};
  return [toolCall(id, CLAUDE_ACTIONS.get(name) ?? "other", name, path ?? fieldSummary(input), fieldLines(rest), path)];
}

const REFUSAL = /^The user doesn't want to proceed[^\n]* the user said:\n([\s\S]*?)(?:\n\nNote: |$)/;

/** What the user decided in a dialog. */
function claudeAnswers(block: Json, result: Json): ChatContent[] {
  const answer = (text: string) => message("info", text).map((item) => ({ ...item, answers: [required(block.tool_use_id)] }) as ChatContent);
  const reason = block.is_error === true && REFUSAL.exec(blockText(block.content))?.[1];
  if (reason) return answer(`Refused: ${reason}`);
  if (typeof result?.plan === "string") return answer("Plan approved");
  if (!Array.isArray(result?.questions) || typeof result.answers !== "object") return [];
  return Object.entries(result.answers ?? {}).flatMap(([question, choice]) => answer(`${question} → ${String(choice)}`));
}

function claudeDiff({ type, content, structuredPatch: patch }: Json): ResultFacts {
  if (type === "create" && typeof content === "string" && content) return { diff: diffOf(signedLines(content, "+")) };
  if (!Array.isArray(patch) || patch.length === 0) return {};
  return {
    diff: diffOf(patch.flatMap((h) => [`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, ...h.lines])),
  };
}

function truncatedRead(banner: string): ChatContent[] {
  return message("info", banner.replace(/^\[|\]$/g, "").split(/ \(\d|\. Call /)[0]!);
}

function claudeToolResult(block: Json, toolUseResult: Json, isOnly: boolean): ChatContent {
  const images = isOnly ? claudePictures(block.content).length : 0;
  const text = blockText(images > 0 ? block.content.filter((part: Json) => part?.type !== "image") : block.content);
  const isError = block.is_error === true;
  const exitCode = isError ? /^Exit code (\d+)(?:\n|$)/.exec(text)?.[1] : undefined;
  return toolResult(block.tool_use_id, text, isError, {
    ...claudeDiff(toolUseResult ?? {}),
    ...(images > 0 && { images }),
    ...(exitCode && { exitCode: Number(exitCode) }),
  });
}

function claudePeerMessage(origin: Json, prompt: Json): ChatContent[] | null {
  if (origin?.kind !== "peer") return null;
  const ours = parseAgentMessages(inboxMessage(userText(prompt)) ?? "");
  return ours ? ours.map(({ from, text }) => ({ kind: "agent", from, text })) : [{ kind: "agent", from: required(origin.name), text: required(origin.body).trim() }];
}

function claudeAttachment(attachment: Json): ChatContent[] {
  switch (attachment?.type) {
    case "queued_command":
      return claudePeerMessage(attachment.origin, attachment.prompt)
        ?? (attachment.isMeta ? [] : withImages(claudeUserText(userText(attachment.prompt)), claudePromptImages({ type: "attachment", attachment }).length));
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

function claudeCompaction({ trigger, preTokens: before, postTokens: after }: Json = {}): ChatContent[] {
  const sizes: ChatContent[] = Number.isSafeInteger(before) && Number.isSafeInteger(after) ? [{ kind: "compact_sizes", before, after }] : [];
  return trigger === "manual" ? sizes : [...sizes, COMPACTED];
}

function claudeContents(e: Json): ChatContent[] {
  // Before the `isMeta` test: some of these records carry that flag.
  if (e.type === "system" && e.subtype === "compact_boundary") return claudeCompaction(e.compactMetadata);
  // The output of a `/compact`. Its boundary comes before the command.
  if (e.repeatsCompactSummary) return [COMPACTED];
  const peer = e.type === "user" ? claudePeerMessage(e.origin, e.message?.content) : null;
  if (peer) return peer;
  if (e.isMeta || e.isCompactSummary) return [];
  const content = e.message?.content;
  switch (e.type) {
    case "user": {
      const results = claudeResults(content);
      const typed = Array.isArray(content) ? content.filter((b) => b?.type !== "tool_result") : content;
      return [
        ...results.flatMap((b) => [claudeToolResult(b, e.toolUseResult, results.length === 1), ...claudeAnswers(b, e.toolUseResult), ...claudeSubagentState(b.tool_use_id, e.toolUseResult)]),
        ...withImages(claudeUserText(userText(typed)), claudePromptImages(e).length),
      ];
    }
    case "assistant":
      return (Array.isArray(content) ? content : []).flatMap((block: Json) => {
        if (block?.type === "text") return e.isApiErrorMessage ? errorNotice(block.text) : message("assistant", block.text);
        if (block?.type === "tool_use") return claudeToolUse(block);
        if (block?.type === "thinking") {
          return message(e.thinkingDisplay === "updates" ? "assistant" : "thought", block.thinking ?? "");
        }
        return [];
      });
    case "attachment":
      return claudeAttachment(e.attachment);
    case "system":
      return claudeSystem(e);
    case "queue-operation":
      return e.operation === "popAll" && typeof e.content === "string" ? [{ kind: "taken_back", text: e.content }] : [];
    default:
      return [];
  }
}

function codexCommand(command: Json): string {
  const argv = (command as Json[]).map(required);
  required(argv[0]);
  const isShell = argv.length === 3 && /(^|\/)(ba|da|z)?sh$/.test(argv[0]!) && /^-l?c$/.test(argv[1]!);
  return isShell ? argv[2]! : argv.join(" ");
}

function localPath(path: string): string {
  return path.startsWith("file://") ? decodeURIComponent(new URL(path).pathname) : path;
}

function codexFileChange(item: Json): ChatContent[] {
  const files = Object.entries<Json>(item.changes ?? {}).map(([key, { type, move_path: target, unified_diff: hunks, content }]) => {
    const from = localPath(key);
    const path = target ? localPath(target) : from;
    const lines = typeof hunks === "string" ? signedLines(hunks, "") : signedLines(content ?? "", type === "delete" ? "-" : "+");
    return { path, heading: `${type} ${target ? `${from} → ${path}` : path}`, lines };
  });
  const names = files.map(({ path }) => path.slice(path.lastIndexOf("/") + 1));
  return [
    toolCall(item.id, "edit", "Edit", names.join(", "), "", files.length === 1 ? files[0]!.path : undefined),
    toolResult(item.id, [item.stdout, item.stderr].filter(Boolean).join("\n"), item.status !== "completed", { diff: diffOfFiles(files) }),
  ];
}

function codexCommandRun(item: Json): ChatContent[] {
  const command = codexCommand(item.command);
  const { exit_code: exitCode, duration } = item;
  return [
    toolCall(item.id, "run", "Shell", commandSummary(command), command),
    toolResult(item.id, item.aggregated_output ?? item.status ?? "", exitCode !== 0, {
      ...(typeof exitCode === "number" && { exitCode }),
      ...(duration && { durationMs: Math.round(duration.secs * 1000 + duration.nanos / 1e6) }),
    }),
  ];
}

const CODEX_SUBAGENT_STATES = new Map<string, SubagentState>([["completed", "done"], ["interrupted", "stopped"], ["interacted", "running"]]);

function codexSubAgent({ id, kind, agent_path: path, agent_thread_id: agentId }: Json): ChatContent[] {
  if (kind === "started") return [subagent(id, codexSubagentName(path), undefined, agentId), { kind: "subagent_state", agentId, callId: id, state: "running" }];
  const state = CODEX_SUBAGENT_STATES.get(kind);
  if (state) return [{ kind: "subagent_state", agentId: required(agentId), state }];
  return message("info", `Subagent ${codexSubagentName(path)} ${required(kind)}`);
}

export const codexSubagentName = (path: Json): string => required(path).split("/").at(-1)!;

const QUESTION_REPLY = /^<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>$/;

/** None when a user typed something that only looks like them. The id of a question is
 * `["request_user_input_async", <call id>, <index>]`. */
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

/** Claude has the first two names for the same work. */
const WEB_ACTIONS = new Map<string, string>([["openPage", "WebFetch"], ["open_page", "WebFetch"], ["findInPage", "Find in page"], ["find_in_page", "Find in page"]]);

function codexWebCall({ id, query, action, results }: Json): ChatContent {
  const { type, url, pattern, queries } = action ?? {};
  const fields = { query: pattern || url ? undefined : query || undefined, queries: queries ?? undefined, pattern, url };
  const found = blocksOf(results)[0];
  const summary = [pattern, url].filter(Boolean).join(" · ") || query || found?.title || found?.url || "";
  return toolCall(id, "other", WEB_ACTIONS.get(type) ?? "WebSearch", summary, fieldLines(fields));
}

function codexExtensionCall({ type: _type, id, kind, results: _results, result: _result, ...input }: Json): ChatContent {
  return toolCall(id, "other", kind, kind === "clock.sleep" ? `${Number(input.durationMs) / 1000} s` : fieldSummary(input), fieldLines(input));
}

function codexExtension(item: Json): ChatContent[] {
  const text = blocksOf(item.results).map((r) => [r.title, r.url, r.snippet].filter(Boolean).join("\n")).join("\n\n");
  return [
    item.kind === "web.search" ? codexWebCall(item) : codexExtensionCall(item),
    toolResult(item.id, text, item.status === "failed"),
  ];
}

function codexCollabCall(item: Json): ChatContent[] {
  const { type: _type, id, tool, status, agents_states: states, ...input } = item;
  // The rows of the subagents say what it waits for.
  if (tool === "wait" && status === "completed") return [];
  const call = toolCall(id, "other", tool, input.prompt ?? "", fieldLines(input));
  return [call, toolResult(id, fieldLines(states), status === "failed")];
}

function codexItem(item: Json): ChatContent[] {
  switch (item?.type) {
    case "UserMessage":
      return withImages(codexUserText(userText(item.content)), blocksOf(item.content).filter((block) => /image/.test(block?.type ?? "")).length);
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

function codexItemOf({ type, payload }: Json): Json {
  if (type !== "event_msg") return undefined;
  if (payload?.type === "item_completed") return payload.item;
  const old = CODEX_OLD_ITEMS.get(payload?.type);
  if (!old) return undefined;
  const { call_id: id, message: content, ...fields } = payload;
  return { ...fields, content, ...old, id };
}

function codexPictures(e: Json): ChatContent[] {
  const images = /_call_output$/.test(e.payload?.type) ? codexImages(e).length : 0;
  return images > 0 ? [{ kind: "pictures", images }] : [];
}

function codexContents(e: Json): ChatContent[] {
  if (e.type === "response_item") return codexPictures(e);
  if (e.type !== "event_msg") return [];
  const payload = e.payload;
  const item = codexItemOf(e);
  if (item) return codexItem(item);
  switch (payload?.type) {
    case "task_complete":
      return [...errorNotice(payload.error?.message ?? ""), ...turnEnd(payload.duration_ms)];
    case "turn_aborted":
      return payload.reason === "interrupted"
        ? [{ kind: "interrupted" }]
        : message("notice", `Turn stopped: ${payload.reason}`);
    case "error":
      return errorNotice(payload.message);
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

export const parseClaudeSubagentLine: LineParser = lineParser(claudeContents, claudeContext, claudeLink);
/** Old versions of Claude wrote its subagents into the log of the session. */
export const parseClaudeLine: LineParser = lineParser(
  (e) => (e.isSidechain ? [] : claudeContents(e)), claudeContext, (e) => (e.isSidechain ? {} : claudeLink(e)),
);
export const parseCodexLine: LineParser = lineParser(codexContents, codexContext, codexLink);

export const codexSubagentParser = (start: number): LineParser => (line) => {
  const ordinal = Number(/"ordinal":(\d+)/.exec(line.slice(0, 200))?.[1] ?? Infinity);
  return ordinal < start ? { ...NO_CONTENT, isCopied: true } : parseCodexLine(line);
};
