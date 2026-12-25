/** One test per row of the chat transcript's record tables
 *  (`doc/main/cli/providers.md#chat-transcript`).
 *
 *  The records keep the field layout of real Claude Code 2.1.3xx and Codex
 *  0.17x logs; every text, path and id in them is invented. */

import { describe, expect, it } from "vitest";
import { markAgentMessage } from "../../src/lib/core/agent/agent-message.ts";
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

describe("a message that `yaco agent send` marked", () => {
  const mark = (from: string, text: string) => markAgentMessage({ from, text });
  const DONE = mark("w-1", "Done.\nSee report.md");
  const done = { kind: "agent", from: "w-1", text: "Done.\nSee report.md" };

  const readers: [string, (text: string) => ChatContent[]][] = [
    ["claude", (text) => claudeUser(text)],
    ["claude, in a turn", (text) => queued({ prompt: text, commandMode: "prompt" })],
    ["claude, a large paste", (text) => claudeUser(`<pasted_content id="a1">\n${text}\n</pasted_content id="a1">`)],
    ["codex", (text) => codexItem({ type: "UserMessage", content: [{ type: "text", text }] })],
  ];
  describe.each(readers)("%s", (_name, read) => {
    it("has its sender", () => {
      expect(read(DONE)).toEqual([done]);
      expect(read(`${DONE} [Image #1]`)).toEqual([{ ...done, text: `${done.text} [Image #1]` }]);
    });
    it("is one item for each, when the TUI joined them", () => {
      expect(read(`${DONE}\n${mark("w-2", "Blocked.")}`)).toEqual([done, { kind: "agent", from: "w-2", text: "Blocked." }]);
    });
    it("can have an end tag in its text", () => {
      const text = "a\n</yaco-message>\n<\\/yaco-message> <\\\\/yaco-message>\nb";
      expect(read(mark("w-1", text))).toEqual([{ ...done, text }]);
    });
    it("has its sender when only the start tag arrived", () => {
      expect(read("<yaco-message from=\"w-1\">")).toEqual([{ ...done, text: expect.stringContaining("incomplete") }]);
    });
    it("is one item for each, also after an image", () => {
      expect(read(`${DONE} [Image #1]\n${mark("w-2", "Blocked.")}`))
        .toEqual([{ ...done, text: `${done.text} [Image #1]` }, { kind: "agent", from: "w-2", text: "Blocked." }]);
    });
    it.each([`${DONE}\nStop the deploy.\n${DONE}`, `Why this?\n${DONE}`, `${DONE}\nWhy this?`, "<yaco-message from=\"w-1\">\nStop the deploy.", mark("a b", "x")])("is text of the user when there is more, or less: %j", (text) => {
      expect(read(text)).toEqual([{ kind: "user", text }]);
    });
  });
});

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
    expect(claudeUser([{ type: "text", text: "look" }, image])).toEqual([{ kind: "user", text: "look\n[image]", images: 1 }]);
    // The TUI has put a mark in the text for it.
    const marked = [{ type: "text", text: "look [Image #4]" }, image];
    expect(claudeUser(marked)).toEqual([{ kind: "user", text: "look [Image #4]", images: 1 }]);
    expect(queued({ prompt: marked })).toEqual([{ kind: "user", text: "look [Image #4]", images: 1 }]);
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

  it("a shell command that the user ran with `!`, and its output", () => {
    expect(claudeUser("<bash-input>ls -a</bash-input>")).toEqual([{ kind: "user", text: "! ls -a" }]);
    expect(claudeUser("<bash-stdout>\u001b[1ma.ts\u001b[0m\n</bash-stdout><bash-stderr>no b.ts</bash-stderr>"))
      .toEqual([{ kind: "notice", text: "a.ts\nno b.ts" }]);
    expect(claudeUser("<bash-stdout></bash-stdout><bash-stderr></bash-stderr>")).toEqual([]);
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

  describe("a subagent", () => {
    const call = (name: string, input: object) => claudeAssistant({ type: "tool_use", id: "toolu_1", name, input });
    const result = (toolUseResult: unknown, isError = false) =>
      claudeUser([{ type: "tool_result", tool_use_id: "toolu_1", content: "text", is_error: isError }], { toolUseResult });
    const ends = (status: string, summary: string, rest = "") => claudeUser(
      `<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n${rest}</task-notification>`,
    );

    it("starts with a call of `Agent`, or `Task` in an old log", () => {
      const start = { kind: "subagent", callId: "toolu_1", name: "Look at it", role: "Explore" };
      for (const name of ["Agent", "Task"]) {
        expect(call(name, { description: "Look at it", prompt: "Go.", subagent_type: "Explore" })).toEqual([start]);
      }
      expect(call("Agent", { description: "Look", prompt: "Go." })).toEqual([{ kind: "subagent", callId: "toolu_1", name: "Look" }]);
    });

    it("ends with the result, or goes on in the background", () => {
      const text = { kind: "tool_result", callId: "toolu_1", text: "text" };
      const state = { kind: "subagent_state", agentId: "a1", callId: "toolu_1" };
      expect(result({ status: "completed", agentId: "a1", totalDurationMs: 5000 }))
        .toEqual([{ ...text, isError: false }, { ...state, state: "done", durationMs: 5000 }]);
      expect(result({ status: "async_launched", isAsync: true, agentId: "a1" }))
        .toEqual([{ ...text, isError: false }, { ...state, state: "running" }]);
      expect(result("Error: no such agent", true)).toEqual([{ ...text, isError: true }]);
      const stopped = { message: "Stopped", task_id: "a1", command: "Look at it" };
      expect(result({ ...stopped, task_type: "local_agent" })[1]).toEqual({ kind: "subagent_state", agentId: "a1", state: "stopped" });
      expect(result({ ...stopped, task_type: "local_bash" })).toHaveLength(1);
      expect(result({ success: true, resumedAgentId: "a1" })[1]).toEqual({ kind: "subagent_state", agentId: "a1", state: "running" });
    });

    it("a notification ends it, but not while it waits for its own background work", () => {
      const state = { kind: "subagent_state", agentId: "a1", callId: "toolu_1" };
      const rest = "<result>I saw <status>failed</status></result>\n<usage><duration_ms>7000</duration_ms></usage>\n";
      expect(ends("completed", 'Agent "x" finished', rest))
        .toEqual([{ kind: "notice", text: 'Agent "x" finished', finished: "toolu_1" }, { ...state, state: "done", durationMs: 7000 }]);
      expect(ends("failed", 'Agent "x" failed: limit')[0]).toEqual({ kind: "notice", text: 'Agent "x" failed: limit' });
      expect(ends("failed", 'Agent "x" failed: limit')[1]).toEqual({ ...state, state: "failed" });
      expect(ends("killed", 'Agent "x" was stopped by user')[1]).toEqual({ ...state, state: "stopped" });
      expect(ends("completed", 'Agent "x" is waiting on its own background work', rest)[1]).toEqual({ ...state, state: "running" });
      expect(ends("completed", 'Background command "x" completed')).toHaveLength(1);
    });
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
    expect(result({ content: "Exit code 3\nbad", is_error: true })).toMatchObject([{ isError: true, exitCode: 3 }]);
    expect(result({ content: "Permission for this command was denied", is_error: true })[0]).not.toHaveProperty("exitCode");
    expect(result({ content: "Exit code 3", is_error: true })).toMatchObject([{ exitCode: 3 }]);
    expect(result({ content: "Exit code 3 is required by policy", is_error: true })[0]).not.toHaveProperty("exitCode");
    expect(result({ content: "Exit code 3\nis what it prints" })[0]).not.toHaveProperty("exitCode");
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
  });

  it("other thinking, when the log has its text", () => {
    expect(claudeAssistant({ type: "thinking", thinking: "The parser is the cause.\n", signature: "s" }))
      .toEqual([{ kind: "thought", text: "The parser is the cause." }]);
    expect(claudeAssistant({ type: "thinking", thinking: "", signature: "s" })).toEqual([]);
  });

  const edited = (toolUseResult: object, isError = false) =>
    claudeUser([{ type: "tool_result", tool_use_id: "toolu_1", content: "updated", is_error: isError }], { toolUseResult });

  it("edit: the hunks as a diff on the result, with counts", () => {
    expect(edited({
      filePath: "/r/a.md", oldString: "b", newString: "c", originalFile: "a\nb\n", replaceAll: false,
      structuredPatch: [
        { oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: [" a", "-b", "+c", "+d"] },
        { oldStart: 9, oldLines: 1, newStart: 10, newLines: 1, lines: ["-x", "+y"] },
      ],
    })).toEqual([{
      kind: "tool_result", callId: "toolu_1", text: "updated", isError: false,
      diff: { text: "@@ -1,2 +1,3 @@\n a\n-b\n+c\n+d\n@@ -9,1 +10,1 @@\n-x\n+y", added: 3, removed: 2 },
    }]);
  });

  it("new file: all its lines are added, and an empty one has no diff", () => {
    const created = (content: string) => edited({ type: "create", filePath: "/r/n.md", content, structuredPatch: [], originalFile: null })[0];
    expect(created("one\n- two\n")).toEqual({
      kind: "tool_result", callId: "toolu_1", text: "updated", isError: false, diff: { text: "+one\n+- two", added: 2, removed: 0 },
    });
    expect(created("")).not.toHaveProperty("diff");
  });

  const system = (subtype: string, fields: object) => claude({ type: "system", subtype, isMeta: false, ...fields });

  it("a message of Claude Code to the user is info, and one without text nothing", () => {
    expect(system("informational", { level: "warning", content: "Backgrounding after the current tool finishes…" }))
      .toEqual([{ kind: "info", text: "Backgrounding after the current tool finishes…" }]);
    expect(system("informational", { level: "info", content: "", pluginRow: { plugin: "p", name: "state:kept" } })).toEqual([]);
  });

  it("a scheduled task, which starts a turn", () => {
    expect(system("scheduled_task_fire", { content: "Claude resuming /loop wakeup (Dec 9 5:16am)", prompt: "Check it" }))
      .toEqual([{ kind: "notice", text: "Claude resuming /loop wakeup (Dec 9 5:16am)" }]);
  });

  it("the end of a turn, with its duration", () => {
    expect(system("turn_duration", { durationMs: 134_000, messageCount: 9 })).toEqual([{ kind: "turn_end", durationMs: 134_000 }]);
    expect(system("turn_duration", {})).toEqual([]);
  });

  it("a read that was cut: the lines, without what it tells the model", () => {
    expect(claude({
      type: "attachment",
      attachment: {
        type: "read_truncation_notice", toolUseID: "toolu_1",
        banner: "[Truncated: PARTIAL view — /r/big.txt: showing lines 1-518 of 613 total (25120 tokens, cap 25000). Call Read with offset=519 limit=518 for the next page.]",
      },
    })).toEqual([{ kind: "info", text: "Truncated: PARTIAL view — /r/big.txt: showing lines 1-518 of 613 total" }]);
  });

  it("an API error is not a reply", () => {
    expect(claude({
      type: "assistant", isApiErrorMessage: true, error: "authentication_failed",
      message: { model: "<synthetic>", role: "assistant", content: [{ type: "text", text: "Login expired · Please run /login" }] },
    })).toEqual([{ kind: "notice", text: "Login expired · Please run /login", isError: true }]);
  });

  it("the recap after an absence", () => {
    expect(claude({ type: "system", subtype: "away_summary", content: "Tests pass.", isMeta: false }))
      .toEqual([{ kind: "recap", text: "Tests pass." }]);
  });

  it("assistant text", () => {
    expect(claudeAssistant({ type: "text", text: "Done." })).toEqual([{ kind: "assistant", text: "Done." }]);
  });

  it("tool_use: each action, with its summary and input", () => {
    const use = (name: string, input: object) => claudeAssistant({ type: "tool_use", id: "toolu_1", name, input });
    expect(use("Bash", { command: "make\nmake test", description: "Build" })).toEqual([{
      kind: "tool", callId: "toolu_1", action: "run", name: "Bash", summary: "Build", isDescribed: true, input: "make\nmake test",
    }]);
    expect(use("Bash", { command: "make", run_in_background: true })).toMatchObject([{ action: "run", isBackground: true }]);
    expect(use("Bash", { command: "make\nmake test" })).toEqual([{
      kind: "tool", callId: "toolu_1", action: "run", name: "Bash", summary: "make make test", input: "make\nmake test",
    }]);
    expect(use("Edit", { file_path: "/r/a.ts", old_string: "a\nb", new_string: "c", replace_all: false })).toEqual([{
      kind: "tool", callId: "toolu_1", action: "edit", name: "Edit", summary: "/r/a.ts",
      input: "old_string: a\nb\nnew_string: c\nreplace_all: false", path: "/r/a.ts",
    }]);
    expect(use("Read", { file_path: "/r/a.ts" })).toMatchObject([{ action: "read", summary: "/r/a.ts", input: "", path: "/r/a.ts" }]);
    expect(use("NotebookEdit", { notebook_path: "/r/a.ipynb", new_source: "x" })).toMatchObject([{ path: "/r/a.ipynb" }]);
    expect(use("Grep", { pattern: "x", path: "/r" })[0]).not.toHaveProperty("path");
    expect(use("mcp__app__wait", { seconds: 5 })).toMatchObject([{ action: "other", summary: "seconds: 5" }]);
    expect(use("mcp__app__tabs", {})).toMatchObject([{ action: "other", summary: "", input: "" }]);
  });

  it("AskUserQuestion: the question as assistant text, and each answer as a line", () => {
    const items = claudeAssistant({
      type: "tool_use", id: "toolu_1", name: "AskUserQuestion",
      input: { questions: [{ question: "Which one?", options: [{ label: "A", description: "first" }, { label: "B" }] }] },
    });
    expect(items).toEqual([{ kind: "assistant", asks: "toolu_1", text: "Which one?\n\n1) A — first\n2) B" }]);

    const result = [{ type: "tool_result", tool_use_id: "toolu_1", content: "Your questions have been answered: …" }];
    const questions = [{ question: "Which one?" }, { question: "Which days?" }];
    expect(claudeUser(result, { toolUseResult: { questions, answers: { "Which one?": "A", "Which days?": "Mon, Tue" } } })).toEqual([
      expect.objectContaining({ kind: "tool_result" }),
      { kind: "info", text: "Which one? → A", answers: ["toolu_1"] },
      { kind: "info", text: "Which days? → Mon, Tue", answers: ["toolu_1"] },
    ]);
    expect(claudeUser(result, { toolUseResult: "Error: The user doesn't want to proceed" }).map(({ kind }) => kind)).toEqual(["tool_result"]);
  });

  it("ExitPlanMode: the plan as assistant text, and the approval as a line", () => {
    expect(claudeAssistant({ type: "tool_use", id: "toolu_1", name: "ExitPlanMode", input: { plan: "# Plan\n1. Go\n", planFilePath: "/p.md" } }))
      .toEqual([{ kind: "assistant", text: "# Plan\n1. Go", isPlan: true }]);
    const result = (toolUseResult: unknown) => claudeUser([{ type: "tool_result", tool_use_id: "toolu_1", content: "…" }], { toolUseResult });
    expect(result({ plan: "# Plan\n1. Go", isAgent: false, filePath: "/p.md" })).toMatchObject([{ kind: "tool_result" }, { kind: "info", text: "Plan approved", answers: ["toolu_1"] }]);
    expect(result("User rejected tool use")).toMatchObject([{ kind: "tool_result" }]);
  });

  it("a message that waited and went back into the input box", () => {
    const parse = (operation: string) => claude({ type: "queue-operation", operation, content: "one" });
    expect(parse("popAll")).toEqual([{ kind: "taken_back", text: "one" }]);
    expect(parse("enqueue")).toEqual([]);
  });

  it("a refusal: the words of the user", () => {
    const refuse = (content: string) => claudeUser([{ type: "tool_result", tool_use_id: "toolu_1", content, is_error: true }], { toolUseResult: `Error: ${content}` });
    const REJECTED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. …).";
    expect(refuse(`${REJECTED} To tell you how to proceed, the user said:\nuse Postgres,\nnot files\n\nNote: The user's next message may contain a correction.`))
      .toMatchObject([{ kind: "tool_result" }, { kind: "info", text: "Refused: use Postgres,\nnot files", answers: ["toolu_1"] }]);
    expect(refuse(`${REJECTED} STOP what you are doing.\n\nNote: x`)).toMatchObject([{ kind: "tool_result" }]);
  });

  it("queued command: same as the user record with that text", () => {
    expect(queued({ prompt: "also run lint", commandMode: "prompt", origin: { kind: "human" } }))
      .toEqual([{ kind: "user", text: "also run lint" }]);
    expect(queued({ prompt: NOTIFICATION, commandMode: "task-notification" })).toMatchObject([{ kind: "notice" }]);
    expect(queued({ prompt: "for the model", commandMode: "prompt", isMeta: true })).toEqual([]);
  });

  it("a message of another Claude session, between turns and in a turn", () => {
    const prompt = '<cross-session-message from="uds:/s" from-name="orch">\nThe build is red.\n</cross-session-message>';
    const origin = { kind: "peer", from: "uds:/s", name: "orch", body: "The build is red." };
    const message = [{ kind: "agent", from: "orch", text: "The build is red." }];
    expect(claudeUser(`Another Claude session sent a message:\n${prompt}`, { isMeta: true, origin })).toEqual(message);
    expect(queued({ prompt, commandMode: "prompt", isMeta: true, origin })).toEqual(message);
    expect(claudeUser(prompt, { isMeta: true, isSidechain: true, origin })).toEqual([]);
  });

  it("a message of our own in the inbox of Claude has no name in its origin", () => {
    const mark = '<yaco-message from="w-a">\nDone.\n\nSee <\\/yaco-message> in x.md\n</yaco-message>';
    const around = `Another Claude session sent a message:\n${mark}\n\nThis came from another Claude session — not typed by your user.`;
    const origin = { kind: "peer", from: "unknown" };
    const message = [{ kind: "agent", from: "w-a", text: "Done.\n\nSee </yaco-message> in x.md" }];
    expect(claudeUser(around, { isMeta: true, origin })).toEqual(message);
    expect(queued({ prompt: mark, commandMode: "prompt", isMeta: true, origin })).toEqual(message);
    expect(claudeUser(around, { isMeta: true })).toEqual([]);
  });

  it("compact boundary, with and without isMeta", () => {
    const boundary = { type: "system", subtype: "compact_boundary", content: "Conversation compacted" };
    expect(claude({ ...boundary, compactMetadata: { trigger: "auto" } })).toEqual([{ kind: "notice", text: "Conversation compacted" }]);
    // Of a `/compact`, the output says it, below the command.
    expect(claude({ ...boundary, compactMetadata: { trigger: "manual" } })).toEqual([]);
    expect(claudeUser("<local-command-stdout>Compacted (ctrl+o to see full summary)\nPreCompact [x] completed</local-command-stdout>", { repeatsCompactSummary: true }))
      .toEqual([{ kind: "notice", text: "Conversation compacted" }]);
    const sizes = { preTokens: 260_178, postTokens: 18_958 };
    const known = { kind: "compact_sizes", before: 260_178, after: 18_958 };
    expect(claude({ ...boundary, compactMetadata: { trigger: "manual", ...sizes } })).toEqual([known]);
    expect(claude({ ...boundary, compactMetadata: { trigger: "auto", ...sizes } })).toEqual([known, { kind: "notice", text: "Conversation compacted" }]);
    const notice = [{ kind: "notice", text: "Conversation compacted" }];
    expect(claude(boundary)).toEqual(notice);
    expect(claude({ ...boundary, isMeta: true })).toEqual(notice);
  });

  describe("the place in the tree", () => {
    const link = (entry: object) => {
      const { id, parentId } = parseClaudeLine(JSON.stringify({ uuid: "u", parentUuid: "p", ...entry }));
      return { id, parentId };
    };
    const result = { type: "tool_result", tool_use_id: "t", content: "ok" };

    it.each([
      ["prompt", { type: "user", message: { content: "hi" } }],
      ["line of the TUI", { type: "system", subtype: "informational", content: "" }],
      ["attachment", { type: "attachment", attachment: { type: "session_cron_carry" } }],
      ["compaction", { type: "system", subtype: "compact_boundary", parentUuid: null, logicalParentUuid: "p" }],
    ])("%s: it can leave a branch", (_name, entry) => {
      expect(link(entry)).toEqual({ id: "u", parentId: "p" });
    });
    it.each([
      ["tool result, because parallel ones share parents", { type: "user", message: { content: [result] } }],
      ["tool result with text", { type: "user", message: { content: [result, { type: "text", text: "no" }] } }],
      ["reply", { type: "assistant", message: { content: [] } }],
      ["first record", { type: "user", parentUuid: null, message: { content: "hi" } }],
    ])("%s: it cannot", (_name, entry) => {
      expect(link(entry)).toEqual({ id: "u", parentId: undefined });
    });
    it("the prompt that starts the first turn", () => {
      const starts = (promptIndex: number, turnIndex: number, extra = {}) => parseClaudeLine(JSON.stringify({
        type: "user", uuid: "u", turnPosition: { promptIndex, turnIndex }, message: { content: "hi" }, ...extra,
      })).startsFirstTurn;
      expect(starts(1, 1)).toBe(true);
      expect(starts(2, 2)).toBeUndefined();
      expect(starts(1, 2)).toBeUndefined(); // A message or notice within the first prompt.
      expect(starts(1, 1, { isCompactSummary: true })).toBeUndefined();
    });
    it("none for a record of a sub-agent", () => {
      expect(link({ type: "user", isSidechain: true, message: { content: "hi" } })).toEqual({ id: undefined, parentId: undefined });
    });
  });

  it("nothing from other, malformed and surprising records", () => {
    expect(claude({ type: "attachment", attachment: { type: "environment" } })).toEqual([]);
    expect(claude({ type: "system", subtype: "stop_hook_summary", hookCount: 1 })).toEqual([]);
    expect(claude({ type: "queue-operation", operation: "enqueue", content: "queued text" })).toEqual([]);
    for (const line of ["", "{not json", "null", "[]", '{"type":"assistant","message":{"content":[null]}}']) {
      expect(parseClaudeLine(line).contents).toEqual([]);
    }
  });
});

describe("where the agent worked", () => {
  it("claude: on what the agent wrote", () => {
    const cwd = (type: string) => parseClaudeLine(JSON.stringify({ type, uuid: "u", cwd: "/r/a", message: { content: [] } })).cwd;
    expect([cwd("assistant"), cwd("user")]).toEqual(["/r/a", undefined]);
  });
  it("codex: on a command, as a path or a URL", () => {
    const cwd = (item: object) => parseCodexLine(JSON.stringify({ type: "event_msg", payload: { type: "item_completed", item } })).cwd;
    expect(cwd({ type: "CommandExecution", id: "c", command: ["ls"], cwd: "file:///r/a%20b" })).toBe("/r/a b");
    expect(cwd({ type: "CommandExecution", id: "c", command: ["ls"], cwd: "/r/a" })).toBe("/r/a");
    expect(cwd({ type: "AgentMessage", content: [] })).toBeNull();
    expect(cwd({ type: "UserMessage", content: [] })).toBeUndefined();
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
      .toEqual([{ kind: "user", text: "[image]", images: 1 }]);
    expect(codexItem({ type: "UserMessage", content: [{ type: "local_image", path: "/p.png" }, { type: "text", text: "[Image #1] look" }] }))
      .toEqual([{ kind: "user", text: "[Image #1] look", images: 1 }]);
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
      { kind: "tool_result", callId: "call_1", text: "ok\n", isError: false, exitCode: 0, durationMs: 1000 },
    ]);
    expect(command({ command: ["git", "status"] })[0]).toMatchObject({ input: "git status" });
    expect(command({ command: ["python", "-c", "print(1)"] })[0]).toMatchObject({ input: "python -c print(1)" });
    expect(command({ status: "failed", exit_code: 2, duration: { secs: 7, nanos: 938_644_009 } })[1])
      .toMatchObject({ isError: true, exitCode: 2, durationMs: 7939 });
  });

  it.each([
    ["cd /r/app && npm test", "npm test"],
    ["cd '/r/my app'; ls", "ls"],
    ["cd /r\nmake", "make"],
    ["cd /r", "cd /r"],
    ["cd /r || exit 1", "cd /r || exit 1"],
    ["cdk deploy && ls", "cdk deploy && ls"],
    ["p=src/app; cat $p/a.ts", "cat $p/a.ts"],
    ["set -euo pipefail\nexport A='x y' B=\"$HOME/b\"\ncd /r && git show $A", "git show $A"],
    ["cd /r; out=$(npm test 2>&1); echo $out", "out=$(npm test 2>&1); echo $out"],
    ['A="$(rm -rf build)"; ls', 'A="$(rm -rf build)"; ls'],
    ["A=`make`; ls", "A=`make`; ls"],
    ["cd\nmake", "cd make"],
    ["CI=1 npm test", "CI=1 npm test"],
    ["A=1", "A=1"],
    ["for f in a b; do cat $f; done", "for f in a b; do cat $f; done"],
  ])("the summary of a command says what it does, not where: %j", (text, summary) => {
    expect(command({ command: ["/bin/bash", "-lc", text] })[0]).toMatchObject({ summary, input: text });
  });

  it("command that the user declined: its status, with no exit code or duration", () => {
    expect(codexItem({ type: "CommandExecution", id: "call_1", command: ["/bin/bash", "-lc", "rm x"], source: "agent", status: "declined" })[1])
      .toEqual({ kind: "tool_result", callId: "call_1", text: "declined", isError: true });
  });

  const change = (changes: object, fields: object = {}) =>
    codexItem({ type: "FileChange", id: "call_2", changes, status: "completed", stdout: "Success.", stderr: "", ...fields });

  it("file change: the diff of one file, and its path", () => {
    expect(change({ "/r/src/a.ts": { type: "update", unified_diff: "@@ -1,2 +1,2 @@\n x\n-a\n+b\n", move_path: null } })).toEqual([
      { kind: "tool", callId: "call_2", action: "edit", name: "Edit", summary: "a.ts", input: "", path: "/r/src/a.ts" },
      {
        kind: "tool_result", callId: "call_2", text: "Success.", isError: false,
        diff: { text: "update /r/src/a.ts\n@@ -1,2 +1,2 @@\n x\n-a\n+b", added: 1, removed: 1 },
      },
    ]);
  });

  it("file change: several files, each with a heading; added and deleted ones count all their lines", () => {
    const [call, result] = change({
      "/r/a.ts": { type: "update", unified_diff: "@@ -1 +1 @@\n-a\n+b\n", move_path: null },
      "/r/new.ts": { type: "add", content: "one\n\n- two\n" },
      "/r/old.ts": { type: "delete", content: "x\ny" },
      "/r/empty.ts": { type: "add", content: "" },
    });
    expect(call).toMatchObject({ summary: "a.ts, new.ts, old.ts, empty.ts" });
    expect(call).not.toHaveProperty("path");
    expect(result).toMatchObject({
      diff: {
        text: "update /r/a.ts\n@@ -1 +1 @@\n-a\n+b\nadd /r/new.ts\n+one\n+\n+- two\ndelete /r/old.ts\n-x\n-y\nadd /r/empty.ts",
        added: 4, removed: 3,
        files: [
          { path: "/r/a.ts", added: 1, removed: 1 }, { path: "/r/new.ts", added: 3, removed: 0 },
          { path: "/r/old.ts", added: 0, removed: 2 }, { path: "/r/empty.ts", added: 0, removed: 0 },
        ],
      },
    });
  });

  it("file change: a move has the new path", () => {
    const [call, result] = change({ "/r/a": { type: "update", unified_diff: "", move_path: "/r/b" } });
    expect(call).toMatchObject({ path: "/r/b" });
    expect(result).toMatchObject({ diff: { text: "update /r/a → /r/b", added: 0, removed: 0 } });
  });

  it("file change that failed: the error, and what it tried", () => {
    expect(change({ "/r/a": { type: "add", content: "x\n" } }, { status: "failed", stdout: "", stderr: "no such folder" })[1])
      .toMatchObject({ text: "no such folder", isError: true, diff: { text: "add /r/a\n+x" } });
    expect(change({ "/r/a": { type: "add", content: "x\n" } }, { status: "failed", stdout: "progress", stderr: "error" })[1])
      .toMatchObject({ text: "progress\nerror" });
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
    expect(call({ status: "failed" })[1]).toMatchObject({ text: "", isError: true });
  });

  it("extension: web search with results, sleep without", () => {
    expect(codexItem({
      type: "Extension", kind: "web.search", id: "ws_1", query: "tmux paste",
      action: { type: "search", query: "tmux paste", queries: null },
      results: [{ type: "text_result", domain: "example.com", ref_id: "r0", title: "T", url: "https://example.com", snippet: "S" }],
    })).toEqual([
{ kind: "tool", callId: "ws_1", action: "other", name: "WebSearch", summary: "tmux paste", input: "query: tmux paste" },
      { kind: "tool_result", callId: "ws_1", text: "T\nhttps://example.com\nS", isError: false },
    ]);
    expect(codexItem({ type: "Extension", kind: "clock.sleep", id: "s_1", durationMs: 5000 }))
      .toMatchObject([{ kind: "tool", name: "clock.sleep", summary: "5 s" }, { kind: "tool_result", callId: "s_1", text: "", isError: false }]);
  });

  it("extension: a picture that was made, without its data", () => {
    const image = (fields: object) => codexItem({ type: "Extension", kind: "image_gen.generation", id: "ig_1", revisedPrompt: "a red cup", ...fields });
    expect(image({ status: "completed", result: "iVBORw0KGgo", savedPath: "/r/cup.png", failure: null })).toMatchObject([
      { name: "image_gen.generation", input: "revisedPrompt: a red cup\nstatus: completed\nsavedPath: /r/cup.png" },
      { kind: "tool_result", isError: false },
    ]);
    expect(image({ status: "failed", result: "" })[1]).toMatchObject({ isError: true });
  });

  it("image view", () => {
    expect(codexItem({ type: "ImageView", id: "call_4", path: "/r/shot.png" })).toEqual([
      { kind: "tool", callId: "call_4", action: "read", name: "View image", summary: "/r/shot.png", input: "/r/shot.png", path: "/r/shot.png" },
      { kind: "tool_result", callId: "call_4", text: "", isError: false, images: 1 },
    ]);
    expect(codexItem({ type: "ImageView", id: "call_4", path: "file:///r/my%20shot.png" })[0]).toMatchObject({ path: "/r/my shot.png" });
  });

  it("collab agent call, with the states that agents reported; a wait is in the rows of the agents", () => {
    const call = (fields: object) => codexItem({
      type: "CollabAgentToolCall", id: "call_5", tool: "closeAgent", status: "completed",
      sender_thread_id: "t-1", receiver_thread_ids: [], receiver_agents: [], agents_states: { "t-2": { status: "completed" } }, ...fields,
    });
    expect(call({})).toMatchObject([{ kind: "tool", name: "closeAgent", action: "other" }, { kind: "tool_result", text: 't-2: {"status":"completed"}', isError: false }]);
    expect(call({ tool: "wait" })).toEqual([]);
    expect(call({ tool: "wait", status: "failed" })).toMatchObject([{ name: "wait" }, { isError: true }]);
  });

  it("context compaction", () => {
    expect(codexItem({ type: "ContextCompaction", id: "x" })).toEqual([{ kind: "notice", text: "Conversation compacted" }]);
  });

  it("aborted turn: by the user, or for another reason", () => {
    expect(codexEvent({ type: "turn_aborted", turn_id: "n-1", reason: "interrupted" })).toEqual([{ kind: "interrupted" }]);
    expect(codexEvent({ type: "turn_aborted", turn_id: "n-1", reason: "budget_limited" }))
      .toEqual([{ kind: "notice", text: "Turn stopped: budget_limited" }]);
  });

  it("a failed turn says why, before its end", () => {
    const error = { message: "You’ve hit your usage limit.", codex_error_info: "usage_limit_exceeded" };
    expect(codexEvent({ type: "task_complete", last_agent_message: null, error, duration_ms: 283 }))
      .toEqual([{ kind: "notice", text: error.message, isError: true }, { kind: "turn_end", durationMs: 283 }]);
  });

  it("error", () => {
    expect(codexEvent({ type: "error", message: "stream disconnected", codex_error_info: "other" }))
      .toEqual([{ kind: "notice", text: "stream disconnected", isError: true }]);
  });

  it("reasoning, when it has a summary", () => {
    expect(codexItem({ type: "Reasoning", id: "r", summary_text: ["**Check the parser**", "It drops lines."], raw_content: [] }))
      .toEqual([{ kind: "thought", text: "**Check the parser**\n\nIt drops lines." }]);
    expect(codexItem({ type: "Reasoning", id: "r", summary_text: [], raw_content: [] })).toEqual([]);
  });

  it("plan", () => {
    expect(codexItem({ type: "Plan", id: "p", text: "1. Fix it" })).toEqual([{ kind: "assistant", text: "1. Fix it" }]);
  });

  it("subagent: where it starts, and what it does from then on", () => {
    const activity = (kind: string) => codexItem({ type: "SubAgentActivity", id: "s", kind, agent_thread_id: "t-2", agent_path: "/root/walls" });
    expect(activity("started")).toEqual([
      { kind: "subagent", callId: "s", name: "walls", agentId: "t-2" },
      { kind: "subagent_state", agentId: "t-2", callId: "s", state: "running" },
    ]);
    expect(activity("completed")).toEqual([{ kind: "subagent_state", agentId: "t-2", state: "done" }]);
    expect(activity("interrupted")).toEqual([{ kind: "subagent_state", agentId: "t-2", state: "stopped" }]);
    expect(activity("interacted")).toEqual([{ kind: "subagent_state", agentId: "t-2", state: "running" }]);
    expect(activity("paused")).toEqual([{ kind: "info", text: "Subagent walls paused" }]);
  });

  it("an item of a type that is not known says so", () => {
    expect(codexItem({ type: "Hologram", id: "h" })).toEqual([{ kind: "info", text: "Not shown: Hologram" }]);
  });

  it("a question that does not stop the agent, with its options", () => {
    const ask = (questions: unknown) => codexItem({
      type: "AgentMessage", id: "call_1", content: [{ type: "Text", text: "Which?\n- A\n- B" }], phase: "final_answer", delivery: "async", questions,
    });
    const text = "Which?\n- A\n- B";
    expect(ask([{ title: "Which?", options: ["A", "B"] }, { title: "Name?", options: null }])).toEqual([
      { kind: "assistant", text, questions: [{ title: "Which?", options: ["A", "B"] }, { title: "Name?", options: [] }], callId: "call_1" },
    ]);
    // `send_message_to_user_async` has the same record with no questions.
    for (const none of [undefined, null, []]) expect(ask(none)).toEqual([{ kind: "assistant", text }]);
  });

  it("the answer to a question of the agent", () => {
    const text = '<send_user_message_question_reply>\n[{"answer":"the second","question":"Which one?","questionItemId":"[\\"request_user_input_async\\",\\"call_1\\",0]"}]\n</send_user_message_question_reply>';
    expect(codexItem({ type: "UserMessage", content: [{ type: "text", text }] })).toEqual([{ kind: "info", text: "Answered: the second", answers: ["call_1"] }]);
  });

  it("a text of the user that only looks like such an answer", () => {
    for (const inside of ["example", "[]", '[{"question":"Which one?"}]']) {
      const text = `<send_user_message_question_reply>${inside}</send_user_message_question_reply>`;
      expect(codexItem({ type: "UserMessage", content: [{ type: "text", text }] })).toEqual([{ kind: "user", text }]);
    }
  });

  it("the end of a turn, with its duration", () => {
    expect(codexEvent({ type: "task_complete", turn_id: "n-1", last_agent_message: "Done.", duration_ms: 19_953 }))
      .toEqual([{ kind: "turn_end", durationMs: 19_953 }]);
    expect(codexEvent({ type: "task_complete", last_agent_message: "Done." })).toEqual([]);
  });

  it("the records of Codex before 0.147", () => {
    expect(codexEvent({ type: "user_message", message: "Fix it\n", images: [], local_images: [], text_elements: [] }))
      .toEqual([{ kind: "user", text: "Fix it" }]);
    expect(codexEvent({ type: "agent_message", message: "Done.", phase: "final_answer", memory_citation: null }))
      .toEqual([{ kind: "assistant", text: "Done." }]);
    expect(codexEvent({
      type: "exec_command_end", call_id: "call_1", process_id: "1", turn_id: "n-1", command: ["/bin/bash", "-lc", "ls"], cwd: "/r",
      parsed_cmd: [], source: "agent", stdout: "", stderr: "", aggregated_output: "a.ts\n", exit_code: 0,
      duration: { secs: 1, nanos: 0 }, formatted_output: "a.ts\n", status: "completed",
    })).toEqual([
      { kind: "tool", callId: "call_1", action: "run", name: "Shell", summary: "ls", input: "ls" },
      { kind: "tool_result", callId: "call_1", text: "a.ts\n", isError: false, exitCode: 0, durationMs: 1000 },
    ]);
    expect(codexEvent({
      type: "patch_apply_end", call_id: "call_2", turn_id: "n-1", stdout: "ok", stderr: "", success: true, status: "completed",
      changes: { "/r/new.ts": { type: "add", content: "one\n" } },
    })).toMatchObject([
      { kind: "tool", callId: "call_2", action: "edit", path: "/r/new.ts" },
      { kind: "tool_result", callId: "call_2", isError: false, diff: { added: 1, removed: 0 } },
    ]);
    expect(codexEvent({ type: "web_search_end", call_id: "ws_1", query: "tmux paste", action: { type: "search" } })).toEqual([
      { kind: "tool", callId: "ws_1", action: "other", name: "WebSearch", summary: "tmux paste", input: "query: tmux paste" },
      { kind: "tool_result", callId: "ws_1", text: "", isError: false },
    ]);
  });

  it("a record of Codex before 0.147 says where the agent worked, as an item does", () => {
    const cwdOf = (payload: object) => parseCodexLine(JSON.stringify({ timestamp: TS, type: "event_msg", payload })).cwd;
    expect(cwdOf({ type: "exec_command_end", call_id: "c", command: ["ls"], cwd: "/r/sub", exit_code: 0 })).toBe("/r/sub");
    expect(cwdOf({ type: "agent_message", message: "See a.ts" })).toBeNull();
    expect(cwdOf({ type: "user_message", message: "Go" })).toBeUndefined();
    const repeated = { timestamp: TS, type: "response_item", payload: { type: "agent_message", content: [] } };
    expect(parseCodexLine(JSON.stringify(repeated))).not.toHaveProperty("cwd");
  });

  it.each([
    [{ query: "", action: { type: "open_page", url: "https://example.com" } }, "WebFetch", "https://example.com", "url: https://example.com"],
    [{ query: "https://example.com/a", action: { type: "openPage", url: "https://example.com/a" } }, "WebFetch", "https://example.com/a", "url: https://example.com/a"],
    [{ query: "'x' in https://example.com", action: { type: "findInPage", url: "https://example.com", pattern: "x" } }, "Find in page", "x · https://example.com", "pattern: x\nurl: https://example.com"],
    [{ query: "a ...", action: { type: "search", query: null, queries: ["a", "b"] } }, "WebSearch", "a ...", 'query: a ...\nqueries: ["a","b"]'],
    [{ query: "", action: { type: "other" }, results: [{ title: "Releases", url: "https://example.com/r" }] }, "WebSearch", "Releases", ""],
    [{ query: "", action: { type: "other" } }, "WebSearch", "", ""],
  ])("a web call says what it did: %#", (fields, name, summary, input) => {
    expect(codexItem({ type: "Extension", kind: "web.search", id: "w", ...fields })[0]).toMatchObject({ name, summary, input });
  });

  it("nothing from bookkeeping and response items", () => {
    expect(codexEvent({ type: "token_count", info: {} })).toEqual([]);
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

  it("keeps the start and the end of a long tool text, with the count of what is missing", () => {
    const text = `${"a".repeat(2500)}${"b".repeat(1000)}${"c".repeat(1494)}ERROR!`;
    const kept = `${"a".repeat(2500)}\n… [1000 characters not shown]\n${"c".repeat(1494)}ERROR!`;
    expect(claudeUser([{ type: "tool_result", tool_use_id: "t", content: text }])[0]).toMatchObject({ text: kept, isCut: true });
    expect(bash(text)).toMatchObject({ input: kept, isCut: true });
    expect(bash("y".repeat(4000))).not.toHaveProperty("isCut");
  });

  it("does not split a surrogate pair at a cut", () => {
    const { input } = bash(`${"y".repeat(2499)}😀${"m".repeat(500)}😀${"z".repeat(1499)}`) as { input: string };
    expect(input).toBe(`${"y".repeat(2499)}\n… [504 characters not shown]\n${"z".repeat(1499)}`);
  });

  it("cuts a long diff at line ends, and counts its lines before", () => {
    const lines = Array.from({ length: 300 }, (_, i) => `+line ${i} ${"x".repeat(20)}`);
    const [, result] = codexItem({
      type: "FileChange", id: "c", status: "completed",
      changes: { "/r/a": { type: "update", unified_diff: `@@ -0,0 +1,300 @@\n${lines.join("\n")}\n` } },
    });
    const { diff } = result as { diff: { text: string; added: number } };
    expect(diff.added).toBe(300);
    expect(diff.text.length).toBeLessThan(4100);
    const [heading, hunk, ...rest] = diff.text.split("\n");
    expect([heading, hunk]).toEqual(["update /r/a", "@@ -0,0 +1,300 @@"]);
    const drawn = new Set(lines);
    expect(rest.filter((line) => !drawn.has(line))).toEqual([expect.stringMatching(/^… \[\d+ characters not shown\]$/)]);
    expect(rest.at(-1)).toBe(lines.at(-1));
  });

  const added = (content: string) => (codexItem({
    type: "FileChange", id: "c", status: "completed", changes: { "/r/a": { type: "add", content } },
  })[1] as { diff: object }).diff;

  it("keeps the sign and both ends of one huge line of a diff", () => {
    expect(added(`${"z".repeat(90_000)}END`)).toEqual({
      text: `add /r/a\n+${"z".repeat(259)}… [89644 characters not shown]${"z".repeat(97)}END`, isCut: true, added: 1, removed: 0,
    });
  });

  it("counts what is missing in the original lines, also when the lines were cut too", () => {
    const lines = Array.from({ length: 15 }, (_, i) => `${String(i).padStart(2, "0")}${"x".repeat(997)}`);
    const drawn = (added(lines.join("\n")) as { text: string }).text.split("\n").slice(1);
    const gap = drawn.findIndex((line) => line.startsWith("…"));
    const after = drawn.length - gap - 1;
    expect(drawn[gap - 1]).toMatch(new RegExp(`^\\+0${gap - 1}x`));
    expect(drawn.at(-1)).toMatch(/^\+14x+… \[640 characters not shown\]x+$/);
    // 1000 characters with the sign, and a line end between two.
    const missing = 15 - gap - after;
    expect(drawn[gap]).toBe(`… [${missing * 1000 + missing - 1} characters not shown]`);
  });

  it("keeps both ends of a change of very many lines", () => {
    const content = Array.from({ length: 400_000 }, (_, i) => `row ${i}`).join("\n");
    const diff = added(content) as { text: string; added: number };
    expect(diff.added).toBe(400_000);
    expect(diff.text).toMatch(/^add \/r\/a\n\+row 0\n[\s\S]*… \[\d+ characters not shown\][\s\S]*\+row 399999$/);
  });

  it("does not cut a long line of a diff that fits", () => {
    const line = `${"z".repeat(1000)}END`;
    expect(added(line)).toEqual({ text: `add /r/a\n+${line}`, added: 1, removed: 0 });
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
