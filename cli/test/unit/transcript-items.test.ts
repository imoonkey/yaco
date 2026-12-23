/** One test per row of the chat transcript's record tables
 *  (`doc/main/cli/providers.md#chat-transcript`).
 *
 *  The records keep the field layout of real Claude Code 2.1.3xx and Codex
 *  0.17x logs; every text, path and id in them is invented. */

import { describe, expect, it } from "vitest";
import {
  parseClaudeLine,
  parseCodexLine,
  type ChatContent,
} from "../../src/lib/core/agent/providers/transcript-items.ts";

const TS = "2026-12-20T10:00:00.000Z";

const claude = (record: object): ChatContent[] =>
  parseClaudeLine(JSON.stringify({ isSidechain: false, uuid: "u-1", timestamp: TS, ...record })).contents;

const claudeUser = (content: unknown, extra: object = {}): ChatContent[] =>
  claude({ type: "user", message: { role: "user", content }, ...extra });

const claudeAssistant = (...content: object[]): ChatContent[] =>
  claude({ type: "assistant", message: { role: "assistant", content, stop_reason: null } });

const queued = (attachment: object): ChatContent[] =>
  claude({ type: "attachment", attachment: { type: "queued_command", source_uuid: "q-1", ...attachment } });

const codexEvent = (payload: object): ChatContent[] =>
  parseCodexLine(JSON.stringify({ timestamp: TS, ordinal: 7, type: "event_msg", payload })).contents;

const codexItem = (item: object): ChatContent[] =>
  codexEvent({ type: "item_completed", thread_id: "t-1", turn_id: "n-1", item, completed_at_ms: 1 });

describe("claude records", () => {
  it("carries the record timestamp", () => {
    const line = JSON.stringify({ type: "user", timestamp: TS, message: { content: "hi" } });
    expect(parseClaudeLine(line).ts).toBe(TS);
  });

  it("user string and text blocks", () => {
    expect(claudeUser("fix the build")).toEqual([{ kind: "user", text: "fix the build" }]);
    expect(claudeUser([{ type: "text", text: "one" }, { type: "text", text: "two" }]))
      .toEqual([{ kind: "user", text: "one\ntwo" }]);
  });

  it("user image block", () => {
    const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
    expect(claudeUser([{ type: "text", text: "look" }, image])).toEqual([{ kind: "user", text: "look\n[image]" }]);
    // The TUI has put a mark in the text for it.
    const marked = [{ type: "text", text: "look [Image #4]" }, image];
    expect(claudeUser(marked)).toEqual([{ kind: "user", text: "look [Image #4]" }]);
    expect(queued({ prompt: marked })).toEqual([{ kind: "user", text: "look [Image #4]" }]);
  });

  it("user text that the TUI folded into a paste tag", () => {
    expect(claudeUser('\n\n<pasted_content id="f477">\nline 1\nline 2\n</pasted_content id="f477">\n'))
      .toEqual([{ kind: "user", text: "line 1\nline 2" }]);
    expect(claudeUser('see:\n<pasted_content id="a1">\nx\n</pasted_content id="a1">\nok?'))
      .toEqual([{ kind: "user", text: "see:\nx\nok?" }]);
  });

  it("nothing from sidechain, meta and compact-summary records", () => {
    expect(claudeUser("sub-agent", { isSidechain: true })).toEqual([]);
    expect(claudeUser("<local-command-caveat>x</local-command-caveat>", { isMeta: true })).toEqual([]);
    expect(claudeUser("This session is being continued", { isCompactSummary: true })).toEqual([]);
  });

  it("slash command, with the name first or the message first", () => {
    expect(claudeUser(
      "<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n" +
      "            <command-args>keep the plan</command-args>",
    )).toEqual([{ kind: "user", text: "/compact keep the plan" }]);
    expect(claudeUser("<command-message>discuss</command-message>\n<command-name>/discuss</command-name>"))
      .toEqual([{ kind: "user", text: "/discuss" }]);
  });

  it("slash command output, without ANSI and not when empty", () => {
    expect(claudeUser("<local-command-stdout>\u001b[2mCompacted\u001b[22m</local-command-stdout>"))
      .toEqual([{ kind: "notice", text: "Compacted" }]);
    expect(claudeUser("<local-command-stdout></local-command-stdout>")).toEqual([]);
  });

  it("slash command and output that are logged as system/local_command", () => {
    const system = (content: string) =>
      claude({ type: "system", subtype: "local_command", level: "info", isMeta: false, content });
    expect(system("<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args></command-args>"))
      .toEqual([{ kind: "user", text: "/model" }]);
    expect(system("<local-command-stdout>Session renamed to: demo</local-command-stdout>"))
      .toEqual([{ kind: "notice", text: "Session renamed to: demo" }]);
  });

  const NOTIFICATION =
    "<task-notification>\n<task-id>b1</task-id>\n<output-file>/tmp/b1.output</output-file>\n" +
    "<status>completed</status>\n<summary>Background command \"make 2&gt;&amp;1\" completed</summary>\n</task-notification>";

  it("task notification", () => {
    expect(claudeUser(NOTIFICATION))
      .toEqual([{ kind: "notice", text: 'Background command "make 2>&1" completed' }]);
  });

  it("interrupt, during a reply and during a tool", () => {
    expect(claudeUser([{ type: "text", text: "[Request interrupted by user]" }])).toEqual([{ kind: "interrupted" }]);
    expect(claudeUser([{ type: "text", text: "[Request interrupted by user for tool use]" }]))
      .toEqual([{ kind: "interrupted" }]);
  });

  it("tool result: string, blocks, error", () => {
    const result = (fields: object) => claudeUser([{ type: "tool_result", tool_use_id: "toolu_1", ...fields }]);
    expect(result({ content: "done", is_error: false }))
      .toEqual([{ kind: "tool_result", callId: "toolu_1", text: "done", isError: false }]);
    expect(result({ content: "exit 1", is_error: true })).toMatchObject([{ isError: true }]);
    expect(result({ content: [{ type: "text", text: "shot" }, { type: "image", source: {} }] }))
      .toMatchObject([{ text: "shot\n[image]", isError: false }]);
    expect(result({ content: [{ type: "tool_reference", tool_name: "WebFetch" }] }))
      .toMatchObject([{ text: "WebFetch" }]);
  });

  it("the updates that the terminal shows between tool calls", () => {
    const update = (thinking: string, thinkingDisplay?: string) =>
      claude({ type: "assistant", thinkingDisplay, message: { role: "assistant", content: [{ type: "thinking", thinking, signature: "s" }] } });
    expect(update("I read the parser first.\n\n", "updates")).toEqual([{ kind: "assistant", text: "I read the parser first." }]);
    expect(update("", "updates")).toEqual([]);
    expect(update("private")).toEqual([]);
  });

  it("the recap after an absence", () => {
    expect(claude({ type: "system", subtype: "away_summary", content: "Tests pass.", isMeta: false }))
      .toEqual([{ kind: "recap", text: "Tests pass." }]);
  });

  it("assistant text, and nothing for thinking", () => {
    expect(claudeAssistant({ type: "text", text: "Done." })).toEqual([{ kind: "assistant", text: "Done." }]);
    expect(claudeAssistant({ type: "thinking", thinking: "hmm", signature: "s" })).toEqual([]);
  });

  it("tool_use: each action, with its summary and input", () => {
    const use = (name: string, input: object) => claudeAssistant({ type: "tool_use", id: "toolu_1", name, input });
    expect(use("Bash", { command: "make\nmake test", description: "Build" })).toEqual([{
      kind: "tool", callId: "toolu_1", action: "run", name: "Bash", summary: "make make test", input: "make\nmake test",
    }]);
    expect(use("Edit", { file_path: "/r/a.ts", old_string: "a\nb", new_string: "c", replace_all: false })).toEqual([{
      kind: "tool", callId: "toolu_1", action: "edit", name: "Edit", summary: "/r/a.ts",
      input: "file_path: /r/a.ts\nold_string: a\nb\nnew_string: c\nreplace_all: false",
    }]);
    expect(use("Read", { file_path: "/r/a.ts" })).toMatchObject([{ action: "read", summary: "/r/a.ts" }]);
    expect(use("mcp__app__wait", { seconds: 5 })).toMatchObject([{ action: "other", summary: "seconds: 5" }]);
    expect(use("mcp__app__tabs", {})).toMatchObject([{ action: "other", summary: "", input: "" }]);
  });

  it("AskUserQuestion: the question as assistant text, then the call", () => {
    const items = claudeAssistant({
      type: "tool_use", id: "toolu_1", name: "AskUserQuestion",
      input: { questions: [{ question: "Which one?", options: [{ label: "A", description: "first" }, { label: "B" }] }] },
    });
    expect(items.map((i) => i.kind)).toEqual(["assistant", "tool"]);
    expect(items[0]).toMatchObject({ text: expect.stringMatching(/Which one\?[\s\S]*1\) A — first\n2\) B/) });
  });

  it("queued command: same as the user record with that text", () => {
    expect(queued({ prompt: "also run lint", commandMode: "prompt", origin: { kind: "human" } }))
      .toEqual([{ kind: "user", text: "also run lint" }]);
    expect(queued({ prompt: NOTIFICATION, commandMode: "task-notification" })).toMatchObject([{ kind: "notice" }]);
    expect(queued({ prompt: "from a peer", commandMode: "prompt", isMeta: true })).toEqual([]);
  });

  it("compact boundary, with and without isMeta", () => {
    const boundary = { type: "system", subtype: "compact_boundary", content: "Conversation compacted" };
    const notice = [{ kind: "notice", text: "Conversation compacted" }];
    expect(claude(boundary)).toEqual(notice);
    expect(claude({ ...boundary, isMeta: true })).toEqual(notice);
  });

  it("nothing from other, malformed and surprising records", () => {
    expect(claude({ type: "attachment", attachment: { type: "environment" } })).toEqual([]);
    expect(claude({ type: "system", subtype: "turn_duration", durationMs: 5 })).toEqual([]);
    expect(claude({ type: "queue-operation", operation: "enqueue", content: "queued text" })).toEqual([]);
    for (const line of ["", "{not json", "null", "[]", '{"type":"assistant","message":{"content":[null]}}']) {
      expect(parseClaudeLine(line).contents).toEqual([]);
    }
  });
});

describe("codex records", () => {
  it("user message, without its skill blocks", () => {
    expect(codexItem({
      type: "UserMessage", id: "m-1", client_id: "c-1",
      content: [
        { type: "text", text: "run $qa now", text_elements: [] },
        { type: "skill", name: "qa", path: "/s/qa/SKILL.md" },
      ],
    })).toEqual([{ kind: "user", text: "run $qa now" }]);
    expect(codexItem({ type: "UserMessage", content: [{ type: "local_image", path: "/p.png" }] }))
      .toEqual([{ kind: "user", text: "[image]" }]);
    expect(codexItem({ type: "UserMessage", content: [{ type: "local_image", path: "/p.png" }, { type: "text", text: "[Image #1] look" }] }))
      .toEqual([{ kind: "user", text: "[Image #1] look" }]);
  });

  it("agent message, commentary and final answer", () => {
    for (const phase of ["commentary", "final_answer"]) {
      expect(codexItem({ type: "AgentMessage", id: "m-2", content: [{ type: "Text", text: "Done." }], phase }))
        .toEqual([{ kind: "assistant", text: "Done." }]);
    }
  });

  const command = (fields: object) => codexItem({
    type: "CommandExecution", id: "call_1", process_id: "9", command: ["/bin/bash", "-lc", "make | tail -1"], cwd: "/r",
    parsed_cmd: [{ type: "unknown", cmd: "make | tail -1" }], source: "unified_exec_startup",
    status: "completed", aggregated_output: "\u001b[32mok\u001b[0m\n", exit_code: 0, duration: { secs: 1, nanos: 0 }, ...fields,
  });

  it("command, without the shell wrapper", () => {
    expect(command({})).toEqual([
      { kind: "tool", callId: "call_1", action: "run", name: "Shell", summary: "make | tail -1", input: "make | tail -1" },
      { kind: "tool_result", callId: "call_1", text: "ok\n", isError: false },
    ]);
    expect(command({ command: ["git", "status"] })[0]).toMatchObject({ input: "git status" });
    expect(command({ command: ["python", "-c", "print(1)"] })[0]).toMatchObject({ input: "python -c print(1)" });
    expect(command({ status: "failed", exit_code: 2 })[1]).toMatchObject({ isError: true });
  });

  it("file change: update, move, add, delete, failure", () => {
    const change = (changes: object, fields: object = {}) =>
      codexItem({ type: "FileChange", id: "call_2", changes, status: "completed", stdout: "Success.", stderr: "", ...fields });
    expect(change({
      "/r/src/a.ts": { type: "update", unified_diff: "@@ -1 +1 @@\n-a\n+b\n", move_path: null },
      "/r/src/new.ts": { type: "add", content: "hello\n" },
    })).toEqual([
      {
        kind: "tool", callId: "call_2", action: "edit", name: "Edit", summary: "a.ts, new.ts",
        input: "update /r/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n\nadd /r/src/new.ts\nhello\n",
      },
      { kind: "tool_result", callId: "call_2", text: "Success.", isError: false },
    ]);
    expect(change({ "/r/a": { type: "update", unified_diff: "", move_path: "/r/b" } })[0])
      .toMatchObject({ input: "update /r/a → /r/b\n" });
    expect(change({ "/r/a": { type: "delete", content: "x" } }, { status: "failed", stdout: "", stderr: "no" })[1])
      .toMatchObject({ text: "no", isError: true });
  });

  it("MCP call: result, error, neither", () => {
    const call = (fields: object) => codexItem({
      type: "McpToolCall", id: "call_3", server: "calendar", tool: "search", arguments: { query: "standup", limit: 5 }, ...fields,
    });
    expect(call({ status: "completed", result: { content: [{ type: "text", text: "2 events" }], isError: false } })).toEqual([
      { kind: "tool", callId: "call_3", action: "other", name: "calendar.search", summary: "standup", input: "query: standup\nlimit: 5" },
      { kind: "tool_result", callId: "call_3", text: "2 events", isError: false },
    ]);
    expect(call({ status: "failed", error: { message: "timed out" } })[1]).toMatchObject({ text: "timed out", isError: true });
    expect(call({ status: "failed" })).toHaveLength(1);
  });

  it("extension: web search with results, sleep without", () => {
    expect(codexItem({
      type: "Extension", kind: "web.search", id: "ws_1", query: "tmux paste",
      action: { type: "search", query: "tmux paste", queries: null },
      results: [{ type: "text_result", domain: "example.com", ref_id: "r0", title: "T", url: "https://example.com", snippet: "S" }],
    })).toEqual([
      {
        kind: "tool", callId: "ws_1", action: "other", name: "web.search", summary: "tmux paste",
        input: 'query: tmux paste\naction: {"type":"search","query":"tmux paste","queries":null}',
      },
      { kind: "tool_result", callId: "ws_1", text: "T\nhttps://example.com\nS", isError: false },
    ]);
    expect(codexItem({ type: "Extension", kind: "clock.sleep", id: "s_1", durationMs: 5000 }))
      .toMatchObject([{ kind: "tool", name: "clock.sleep", summary: "durationMs: 5000" }]);
  });

  it("image view", () => {
    expect(codexItem({ type: "ImageView", id: "call_4", path: "/r/shot.png" })).toEqual([
      { kind: "tool", callId: "call_4", action: "read", name: "View image", summary: "/r/shot.png", input: "/r/shot.png" },
    ]);
  });

  it("collab agent call, with a result when agents reported a state", () => {
    const call = (states: object) => codexItem({
      type: "CollabAgentToolCall", id: "call_5", tool: "wait", status: "completed",
      sender_thread_id: "t-1", receiver_thread_ids: [], receiver_agents: [], agents_states: states,
    });
    expect(call({})).toMatchObject([{ kind: "tool", name: "wait", action: "other" }]);
    expect(call({ "t-2": { status: "completed" } })[1])
      .toMatchObject({ kind: "tool_result", text: 't-2: {"status":"completed"}', isError: false });
  });

  it("context compaction", () => {
    expect(codexItem({ type: "ContextCompaction", id: "x" })).toEqual([{ kind: "notice", text: "Conversation compacted" }]);
  });

  it("aborted turn: by the user, or for another reason", () => {
    expect(codexEvent({ type: "turn_aborted", turn_id: "n-1", reason: "interrupted" })).toEqual([{ kind: "interrupted" }]);
    expect(codexEvent({ type: "turn_aborted", turn_id: "n-1", reason: "budget_limited" }))
      .toEqual([{ kind: "notice", text: "Turn stopped: budget_limited" }]);
  });

  it("error", () => {
    expect(codexEvent({ type: "error", message: "stream disconnected", codex_error_info: "other" }))
      .toEqual([{ kind: "notice", text: "stream disconnected" }]);
  });

  it("nothing from reasoning, sub-agents, bookkeeping and response items", () => {
    expect(codexItem({ type: "Reasoning", id: "r", summary_text: ["x"], raw_content: [] })).toEqual([]);
    expect(codexItem({ type: "SubAgentActivity", id: "s", kind: "started", agent_path: "/a" })).toEqual([]);
    expect(codexEvent({ type: "task_complete", last_agent_message: "Done." })).toEqual([]);
    const injected = { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>" }] };
    expect(parseCodexLine(JSON.stringify({ timestamp: TS, type: "response_item", payload: injected })).contents).toEqual([]);
  });
});

describe("a record without a field that its item needs", () => {
  it("yields nothing", () => {
    expect(claudeAssistant({ type: "tool_use" })).toEqual([]);
    expect(claudeUser([{ type: "tool_result", content: "x" }])).toEqual([]);
    expect(claude({ type: "unknown", subtype: "compact_boundary" })).toEqual([]);
    expect(codexItem({ type: "CommandExecution", command: ["ls"], exit_code: 0 })).toEqual([]);
    expect(codexItem({ type: "CommandExecution", id: "x" })).toEqual([]);
    expect(codexItem({ type: "CommandExecution", id: "x", command: [] })).toEqual([]);
    expect(codexItem({ type: "Extension", id: "x" })).toEqual([]);
    expect(codexItem({ type: "McpToolCall", id: "x" })).toEqual([]);
  });
});

describe("limits", () => {
  const bash = (input: string) => claudeAssistant({ type: "tool_use", id: "t", name: "Bash", input: { command: input } })[0]!;

  it("caps tool input and result at 4000 characters with a mark", () => {
    const [result] = claudeUser([{ type: "tool_result", tool_use_id: "t", content: "x".repeat(5000) }]);
    expect(result).toMatchObject({ text: `${"x".repeat(4000)}\n… [1000 more characters]` });
    expect(bash("y".repeat(4001))).toMatchObject({ input: `${"y".repeat(4000)}\n… [1 more characters]` });
    expect(bash("y".repeat(4000))).toMatchObject({ input: "y".repeat(4000) });
  });

  it("does not split a surrogate pair at the cap", () => {
    expect(bash(`${"y".repeat(3999)}😀z`)).toMatchObject({ input: `${"y".repeat(3999)}\n… [3 more characters]` });
  });

  it("keeps the summary on one line of at most 160 characters", () => {
    const { summary } = bash(`a\n\tb ${"c".repeat(300)}`) as { summary: string };
    expect(summary).toMatch(/^a b c+…$/);
    expect(summary).toHaveLength(160);
  });

  it("does not cap user and assistant text", () => {
    const long = "z".repeat(50_000);
    expect(claudeUser(long)).toEqual([{ kind: "user", text: long }]);
    expect(claudeAssistant({ type: "text", text: long })).toEqual([{ kind: "assistant", text: long }]);
  });
});
