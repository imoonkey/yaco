/** `yaco agent answer` against a terminal that takes keys: the exact keys for each kind of
 *  question, and no key after anything that is not as expected. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answer, parseAnswerRequest } from "../../../src/commands/agent/answer.ts";
import { markCrashed } from "../../../src/commands/agent/mark-crashed.ts";
import { status } from "../../../src/commands/agent/status.ts";
import { interrupt } from "../../../src/commands/agent/interrupt.ts";
import { runHookEventForSession } from "../../../src/lib/core/agent/hook-event.ts";
import { applyPromptEvent, deletePrompts, readOpenPromptsSync, readResultsSync } from "../../../src/lib/core/agent/prompt-store.ts";
import type { PromptQuestion, QuestionAnswer } from "../../../src/lib/core/agent/prompts.ts";
import { viewPrompt } from "../../../src/lib/core/agent/prompt-view.ts";
import { readState, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";
import { FakeDialog } from "../../helpers/fake-dialog.ts";

const m = vi.hoisted(() => ({
  slept: 0,
  screen: (): string => "",
  press: (_key: string) => {},
  paste: (_text: string) => {},
  /** Before the look of a paste. */
  loadMs: 0,
}));
vi.mock("../../../src/lib/core/sleep.ts", () => {
  const now = Date.now.bind(Date);
  Date.now = () => now() + m.slept;
  return { sleepSync: (ms: number) => { m.slept += ms; } };
});
vi.mock("../../../src/lib/core/agent/tmux.ts", async (original) => {
  const real = await original<typeof import("../../../src/lib/core/agent/tmux.ts")>();
  return {
    ...real,
    captureScreen: () => m.screen(),
    checkSessionAlive: () => true,
    snapshotTmuxProbe: () => ({ alive: () => true, agentPid: () => 1, mayAsk: () => false }),
    sendRawKeys: (_: string, key: string) => m.press(key),
    pasteText: (_: string, chunks: string[], beforeKey: (pasted: number) => void) => {
      for (const [i, chunk] of chunks.entries()) {
        m.slept += m.loadMs;
        beforeKey(i);
        m.paste(chunk);
      }
    },
  };
});

const option = (label: string) => ({ label, description: `about ${label}` });
const question = (header: string, multiSelect = false): PromptQuestion => ({
  header, question: `Which ${header}?`, options: ["One", "Two", "Three"].map(option), multiSelect,
});

const STATE: SessionState = {
  handle: "worker", provider: "claude", sessionPath: "/tmp/answer", pid: 0, sessionId: "s",
  status: "processing", createdAt: "2026-12-23T00:00:00.000Z",
};
const TOOL = { claude: "AskUserQuestion", codex: "request_user_input" };
const ENV = { ...process.env };
let dir: string;
let tui: FakeDialog;

const ask = (questions: PromptQuestion[], agentId?: string, id = "call-1") => runHookEventForSession(readState("worker")!, "PreToolUse", {
  tool_name: TOOL[tui.provider], tool_input: new FakeDialog(tui.provider, questions).input, tool_use_id: id, agent_id: agentId,
});
/** The hook of the call after the last key. */
const report = (event = "PostToolUse", id = "call-1") => void runHookEventForSession(readState("worker")!, event, {
  tool_name: TOOL[tui.provider], tool_input: tui.input, tool_response: tui.response, tool_use_id: id,
});
const open = () => readOpenPromptsSync("worker", STATE.createdAt).open;
const send = (answers: QuestionAnswer[], id = open()[0]!.id) => answer("worker", { id, answers });

async function show(provider: "claude" | "codex", questions: PromptQuestion[]): Promise<void> {
  tui = new FakeDialog(provider, questions);
  m.screen = () => tui.screen();
  m.press = (key) => {
    tui.press(key);
    if (key === "Enter" && tui.submitted) report();
  };
  m.paste = (text) => tui.paste(text);
  writeState({ ...STATE, provider });
  applyPromptEvent("worker", STATE.createdAt, { event: "SessionStart" }); // Of the dialog before it.
  await ask(questions);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-answer-"));
  delete process.env["YACO_AGENT_SESSIONS_DIR"];
  process.env["YACO_HOME"] = dir;
  m.loadMs = 0;
  // The tests can run in the terminal of an agent.
  for (const key of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID"]) delete process.env[key];
});
afterEach(() => {
  process.env = { ...ENV };
  rmSync(dir, { recursive: true, force: true });
});

const conflict = (details?: object) => expect.objectContaining({ code: "CONFLICT", ...(details ? { details } : {}) });
const UNKNOWN = expect.objectContaining({ code: "INTERNAL", details: { unknown: true } });

describe("the keys", () => {
  it.each<[string, "claude" | "codex", PromptQuestion[], QuestionAnswer[], string[], string[]]>([
    ["one option", "claude", [question("A")], [{ options: [1] }], ["Down", "Enter"], ["Two"]],
    ["one option", "codex", [question("A")], [{ options: [2] }], ["Down", "Down", "Enter"], ["Three"]],
    ["a text", "claude", [question("A")], [{ options: [], text: "my own" }], ["Down", "Down", "Down", "paste", "Enter"], ["my own"]],
    ["a text with a line that looks like a border", "codex", [question("A")], [{ options: [], text: "First\n───\nLast" }],
      ["Down", "Down", "Down", "Tab", "paste", "paste", "paste", "Enter"], ["First\n───\nLast"]],
    ["a text of two lines", "codex", [question("A")], [{ options: [], text: "my\nown" }],
      ["Down", "Down", "Down", "Tab", "paste", "paste", "Enter"], ["my\nown"]],
    ["a text that looks like a checkbox", "claude", [question("A")], [{ options: [], text: "[ ] own" }], ["Down", "Down", "Down", "paste", "Enter"], ["[ ] own"]],
    ["a text that ends as a button", "claude", [question("A")], [{ options: [], text: "Review\nSubmit" }],
      ["Down", "Down", "Down", "paste", "paste", "Enter"], ["Review\nSubmit"]],
    ["several options and a text", "claude", [question("A", true)], [{ options: [0, 2], text: "x" }],
      ["Space", "Down", "Down", "Space", "Down", "paste", "Down", "Enter"], ["One, Three, x"]],
    ["several options", "claude", [question("A", true)], [{ options: [1] }],
      ["Down", "Space", "Down", "Down", "Down", "Enter"], ["Two"]],
    ["several questions", "claude", [question("A"), question("B", true), question("C")], [{ options: [0] }, { options: [0], text: "x" }, { options: [1] }],
      ["Enter", "Space", "Down", "Down", "Down", "paste", "Down", "Enter", "Down", "Enter", "Enter"], ["One", "One, x", "Two"]],
    ["several questions", "codex", [question("A"), question("B")], [{ options: [1] }, { options: [], text: "x" }],
      ["Down", "Enter", "Down", "Down", "Down", "Tab", "paste", "Enter"], ["Two", "x"]],
  ])("%s, %s", async (_, provider, questions, answers, keys, submitted) => {
    await show(provider, questions);
    expect(readState("worker")).toMatchObject({ status: "blocked", blockReason: "question" });
    const { id } = open()[0]!;
    expect(await send(answers)).toBe(true);
    expect(tui.keys).toEqual(keys);
    expect(tui.submitted).toEqual(submitted);
    expect(open()).toEqual([]);
    expect(readState("worker")).toMatchObject({ status: "processing" });
    expect(readResultsSync("worker")).toEqual([{ id, answers, state: "confirmed" }]);
  });

  it("looks again when it takes long to load the text", async () => {
    await show("claude", [question("A")]);
    Object.assign(tui, { cursor: 3 });
    m.loadMs = 105;
    await send([{ options: [], text: "own" }]);
    expect(tui.keys).toEqual(["paste", "Enter"]);
  });

  it("a text that cannot be pasted in time leaves no result", async () => {
    await show("claude", [question("A")]);
    Object.assign(tui, { cursor: 3 });
    m.loadMs = 105;
    const { screen } = m;
    let looks = 0;
    m.screen = () => { if (++looks > 3) m.slept += 150; return screen(); };
    await expect(send([{ options: [], text: "own" }])).rejects.toThrow("too slow");
    expect(tui.keys).toEqual([]);
    expect(readResultsSync("worker")).toEqual([]);
  });

  it("starts from the row that somebody moved to", async () => {
    await show("claude", [question("A")]);
    tui.cursor = 2;
    await send([{ options: [0] }]);
    expect(tui.keys).toEqual(["Up", "Up", "Enter"]);
  });
});

/** A dialog in each place of the way, for both providers. */
const LONG: [provider: "claude" | "codex", questions: PromptQuestion[], answers: QuestionAnswer[], keys: number][] = [
  ["claude", [question("A"), question("B", true)], [{ options: [1] }, { options: [1], text: "x\ny" }], 11],
  ["codex", [question("A"), question("B")], [{ options: [1] }, { options: [], text: "x\ny" }], 9],
];

describe.each(LONG)("a change on the way, %s", (provider, questions, answers, total) => {
  beforeEach(() => show(provider, questions));

  it("without a change it takes all keys", async () => {
    await send(answers);
    expect(tui.keys).toHaveLength(total);
  });

  it("a terminal that gets narrow on the way changes nothing", async () => {
    const { press } = m;
    m.press = (key) => { press(key); tui.width = 46; };
    await send(answers);
    expect(tui.keys).toHaveLength(total);
  });

  it("another dialog after any key gets no further key", async () => {
    for (let after = 0; after < total; after++) {
      await show(provider, questions);
      const other = new FakeDialog(provider, [question("Z")]);
      const { id } = open()[0]!;
      const { press, paste } = m;
      const swap = () => { if (tui.keys.length === after) m.screen = () => other.screen(); };
      m.press = (key) => { press(key); swap(); };
      m.paste = (text) => { paste(text); swap(); };
      swap();
      const isPartial = after > 0;
      await expect(send(answers), `after ${after}`).rejects.toEqual(isPartial ? conflict({ partial: true }) : conflict());
      expect(tui.keys, `after ${after}`).toHaveLength(after);
      const held = readResultsSync("worker").find((result) => result.id === id);
      expect(held?.state).toBe(isPartial ? "partial" : undefined);
    }
  });

  it("another record after any key gets no further key", async () => {
    for (let after = 1; after < total; after++) {
      await show(provider, questions);
      const { press, paste } = m;
      const replace = () => {
        if (tui.keys.length !== after) return;
        applyPromptEvent("worker", STATE.createdAt, { event: "PostToolUse", toolUseId: "call-1" });
        applyPromptEvent("worker", STATE.createdAt, { event: "PreToolUse", tool: TOOL[provider], input: { questions }, toolUseId: "call-2" });
      };
      m.press = (key) => { press(key); replace(); };
      m.paste = (text) => { paste(text); replace(); };
      await expect(send(answers), `after ${after}`).rejects.toEqual(conflict({ partial: true }));
      expect(tui.keys, `after ${after}`).toHaveLength(after);
    }
  });

  it("somebody who answers the first question in the terminal stops it", async () => {
    let looks = 0;
    const { screen } = m;
    m.screen = () => { if (++looks === 3) tui.press("Enter"); return screen(); };
    await expect(send(answers)).rejects.toThrow("began to answer in Terminal");
    expect(tui.keys).toEqual(["Enter"]); // Of that person.
  });

  it("a key that does nothing stops it", async () => {
    m.press = (key) => { tui.keys.push(key); };
    await expect(send(answers)).rejects.toEqual(conflict({ partial: true }));
    expect(tui.keys).toHaveLength(1);
  });

  it("a partial answer is never tried again", async () => {
    const { press } = m;
    m.press = (key) => { tui.keys.push(key); };
    await expect(send(answers)).rejects.toEqual(conflict({ partial: true }));
    m.press = press;
    await expect(send(answers)).rejects.toEqual(conflict({ partial: true }));
    expect(tui.keys).toHaveLength(1);
  });

  it("a slow screen gets no key", async () => {
    m.screen = () => { m.slept += 150; return tui.screen(); };
    await expect(send(answers)).rejects.toThrow("too slow");
    expect(tui.keys).toEqual([]);
    expect(readResultsSync("worker")).toEqual([]);
  });
});

it("an agent that crashes on the way gets no result back", async () => {
  await show("claude", [question("A")]);
  m.press = (key) => { tui.press(key); markCrashed("worker", 1, STATE.createdAt); m.screen = () => "the shell"; };
  await expect(send([{ options: [], text: "a secret" }])).rejects.toThrow("ended");
  expect(readResultsSync("worker")).toEqual([]);
});

describe("which prompt", () => {
  const one = [question("A")];
  beforeEach(() => show("claude", one));

  it("an old id gets no key", async () => {
    await expect(send([{ options: [0] }], "old")).rejects.toEqual(conflict());
    expect(tui.keys).toEqual([]);
  });

  it.each([
    ["checked", () => { tui.chosen[0]!.options = [1]; }],
    ["typed", () => { tui.chosen[0]!.text = "draft"; }],
  ])("a dialog that somebody %s in gets no key", async (_, change) => {
    await show("claude", [question("A", true)]);
    change();
    await expect(send([{ options: [0] }])).rejects.toThrow("began to answer in Terminal");
    expect(tui.keys).toEqual([]);
  });

  it("two agents with the same question: no key", async () => {
    await ask(one, "sub-1", "call-2");
    await expect(send([{ options: [0] }])).rejects.toThrow("not certain");
    expect(tui.keys).toEqual([]);
  });

  it("two agents with different questions: the one on the screen", async () => {
    await ask([question("B")], "sub-1", "call-2");
    const [first, second] = open();
    await expect(send([{ options: [0] }], second!.id)).rejects.toThrow("another prompt");
    await send([{ options: [0] }], first!.id);
    expect(readState("worker")).toMatchObject({ status: "blocked", notice: "Which B?" });
  });

  it("a question of a subagent gets no key", async () => {
    applyPromptEvent("worker", STATE.createdAt, { event: "SessionStart" });
    await ask(one, "sub-1", "call-2");
    await expect(send([{ options: [0] }])).rejects.toThrow("A subagent asks");
    expect(tui.keys).toEqual([]);
  });

  it.each(["claude", "codex"] as const)("two questions of %s that the report cannot tell apart get no key", async (provider) => {
    const answers = [{ options: [0] }, { options: [1] }];
    const sameText = [question("A"), { ...question("B"), question: question("A").question }];
    const sameId = [question("A"), { ...question("A"), question: "Which other?" }]; // The fake uses the header.
    await show(provider, provider === "claude" ? sameText : sameId);
    await expect(send(answers)).rejects.toThrow("the same name");
    expect(tui.keys).toEqual([]);
    await show(provider, provider === "claude" ? sameId : sameText);
    expect(await send(answers)).toBe(true);
  });

  it.each([["Enter", 0], ["Down", 1]])("another session with the same name gets no key: %s", async (_, option) => {
    let looks = 0;
    m.screen = () => {
      if (++looks === 3) writeState({ ...readState("worker")!, createdAt: "2026-12-24T00:00:00.000Z" });
      return tui.screen();
    };
    await expect(send([{ options: [option] }])).rejects.toThrow("replaced");
    expect(tui.keys).toEqual([]);
  });

  it("somebody who begins between the two looks stops it", async () => {
    let looks = 0;
    m.screen = () => { if (++looks === 2) tui.chosen[0]!.text = "draft"; return tui.screen(); };
    await expect(send([{ options: [0] }])).rejects.toThrow("began to answer in Terminal");
    expect(tui.keys).toEqual([]);
  });

  it("somebody who chooses after both looks, but before the first key, stops it", async () => {
    await show("claude", [question("A", true)]);
    let looks = 0;
    const { screen } = m;
    m.screen = () => { if (++looks === 3) tui.press("Space"); return screen(); };
    await expect(send([{ options: [1] }])).rejects.toThrow("began to answer in Terminal");
    expect(tui.keys).toEqual(["Space"]); // Of that person.
    expect(readResultsSync("worker")).toEqual([]);
  });

  it("a dialog that opens for the second look stops it", async () => {
    let looks = 0;
    const other = new FakeDialog("claude", [question("Z")]);
    m.screen = () => (++looks === 2 ? other : tui).screen();
    await expect(send([{ options: [0] }])).rejects.toEqual(conflict());
    expect(tui.keys).toEqual([]);
  });

  it("a prompt for Terminal only makes each other one uncertain", async () => {
    await runHookEventForSession(readState("worker")!, "PermissionRequest", { tool_name: "Bash", tool_input: { command: "ls" }, agent_id: "sub-1" });
    await expect(send([{ options: [0] }])).rejects.toThrow("not certain");
    expect(tui.keys).toEqual([]);
  });

  it("a record that comes between the two looks stops it", async () => {
    let looks = 0;
    m.screen = () => {
      if (++looks === 2) applyPromptEvent("worker", STATE.createdAt, { event: "PreToolUse", tool: TOOL.claude, input: { questions: one }, agentId: "sub-1", toolUseId: "call-2" });
      return tui.screen();
    };
    await expect(send([{ options: [0] }])).rejects.toThrow("not certain");
    expect(tui.keys).toEqual([]);
  });

  it("the status has all that an answer needs, only while the prompt is open", async () => {
    const { prompt } = await status("worker");
    expect(prompt).toEqual({ id: open()[0]!.id, questions: one, answerable: true });
    await send([{ options: [1] }], prompt!.id);
    expect(await status("worker")).not.toHaveProperty("prompt");
  });

  it("the status comes also when the screen cannot be read", async () => {
    m.screen = () => { throw new Error("no server"); };
    const shown = await status("worker");
    expect(shown).toMatchObject({ status: "blocked" });
    expect(shown).not.toHaveProperty("prompt");
  });

  it("the view and the command agree", () => {
    const view = () => viewPrompt(readOpenPromptsSync("worker", STATE.createdAt), readResultsSync("worker"), tui.screen(), "claude");
    expect(view()).toEqual({ id: open()[0]!.id, questions: one, answerable: true });
    tui.chosen[0]!.text = "draft";
    expect(view()).toMatchObject({ questions: one, answerable: false, reason: expect.stringContaining("began to answer") });
    tui.open = false;
    expect(view()).toMatchObject({ questions: one, answerable: false });
  });
});

describe("the last key", () => {
  beforeEach(() => show("claude", [question("A")]));
  const goal = [{ options: [0] }];

  it("one that fails, or has no effect, is `unknown` and never sent again", async () => {
    for (const press of [() => { throw new Error("tmux"); }, (key: string) => { tui.keys.push(key); }]) {
      await show("claude", [question("A")]);
      const { id } = open()[0]!;
      const works = m.press;
      m.press = press;
      await expect(send(goal)).rejects.toEqual(UNKNOWN);
      const count = tui.keys.length;
      m.press = works;
      await expect(send(goal, id)).rejects.toEqual(UNKNOWN);
      expect(tui.keys).toHaveLength(count);
    }
  });

  it("an equal question that comes when the key has no effect does not confirm it", async () => {
    m.press = (key) => {
      tui.keys.push(key);
      applyPromptEvent("worker", STATE.createdAt, { event: "PreToolUse", tool: TOOL.claude, input: { questions: [question("A")] }, agentId: "sub-1", toolUseId: "call-2" });
    };
    await expect(send(goal)).rejects.toEqual(UNKNOWN);
  });

  it.each<[string, () => void]>([
    ["a screen that is not clear", () => { m.screen = () => "half a repaint"; }],
    ["a dialog that a cancel closed", () => { tui.open = false; report("PostToolUseFailure"); }],
    ["a dialog that closed with no hook", () => { tui.open = false; }],
    ["a marker in place of the record", () => void ask([question("A")], undefined, "call-2")],
    ["a crash", () => { deletePrompts("worker"); }],
    ["another answer from the terminal", () => { tui.press("Down"); tui.press("Enter"); report(); }],
  ])("%s does not confirm it", async (_, effect) => {
    m.press = effect;
    await expect(send(goal)).rejects.toEqual(UNKNOWN);
  });

  it("a hook that comes after the wait confirms it for a retry", async () => {
    const { id } = open()[0]!;
    m.press = (key) => tui.press(key);
    await expect(send(goal)).rejects.toEqual(UNKNOWN);
    report();
    expect(await send(goal, id)).toBe(false);
    expect(tui.keys).toEqual(["Enter"]);
  });

  it("the hook confirms it also when the next dialog is open", async () => {
    const { press } = m;
    m.press = (key) => { press(key); m.screen = () => new FakeDialog("claude", [question("Z")]).screen(); };
    expect(await send(goal)).toBe(true);
  });

  it("Codex that is about to go on by itself gets no key", async () => {
    const recorded = readFileSync(new URL("../../fixtures/screens/dialog/codex-expiring-narrow.ansi", import.meta.url), "utf-8");
    const color: PromptQuestion = {
      header: "Color", question: "Which color do you want?", multiSelect: false,
      options: [{ label: "Red", description: "Warm color" }, { label: "Green", description: "Calm color" }],
    };
    for (const [asked, screen] of [
      [question("A"), () => tui.screen().replace("(1 unanswered)", "(1 unanswered) · auto-resolves in 2s")],
      [color, () => recorded], // A narrow terminal cuts the time off.
    ] as const) {
      await show("codex", [asked]);
      m.screen = screen;
      expect(viewPrompt(readOpenPromptsSync("worker", STATE.createdAt), [], screen(), "codex")).toMatchObject({ answerable: false });
      await expect(send(goal)).rejects.toThrow("goes on without an answer");
      expect(tui.keys).toEqual([]);
    }
  });

  it("the result is there before the key", async () => {
    const { press } = m;
    m.press = (key) => {
      expect(readResultsSync("worker")).toEqual([expect.objectContaining({ state: "unknown" })]);
      press(key);
    };
    await send(goal);
  });

  it("a retry after the hook deleted the record gets the result, and no key", async () => {
    const { id } = open()[0]!;
    await send(goal);
    expect(open()).toEqual([]);
    expect(await send(goal, id)).toBe(false);
    await expect(send([{ options: [1] }], id)).rejects.toThrow("Already answered");
    expect(tui.keys).toEqual(["Enter"]);
  });

  it("keeps twenty results", async () => {
    for (let i = 0; i < 22; i++) {
      await show("claude", [question("A")]);
      await send(goal);
    }
    expect(readResultsSync("worker")).toHaveLength(20);
    await show("claude", [question("A")]);
    m.press = () => { tui.press("Down"); tui.press("Enter"); report(); };
    await expect(send(goal)).rejects.toEqual(UNKNOWN);
    expect(readResultsSync("worker")).toHaveLength(20);
  });

  it.each([0, 1])("somebody who presses the last key first, for option %i, does not hide the result", async (option) => {
    const { id } = open()[0]!;
    const { screen } = m;
    m.screen = () => {
      if (tui.open && readResultsSync("worker")[0]?.state === "unknown") { tui.press("Enter"); report(); }
      return screen();
    };
    expect(await send([{ options: [option] }])).toBe(true);
    m.screen = screen;
    expect(await send([{ options: [option] }], id)).toBe(false);
  });

  it("two answers at once: one goes out", async () => {
    const { id } = open()[0]!;
    const results = await Promise.all([send(goal, id), send(goal, id)]);
    expect(results.sort()).toEqual([false, true]);
    expect(tui.keys).toEqual(["Enter"]);
  });

  it("a Stop at the same time waits, and presses nothing in the dialog", async () => {
    await expect(Promise.all([interrupt("worker"), send(goal)])).resolves.toEqual([{ interrupted: false, ended: false }, true]);
    expect(tui.keys).toEqual(["Enter"]);
  });
});

describe("the request", () => {
  const parse = (answers: unknown) => (parseAnswerRequest(JSON.stringify({ id: "x", answers })) as { answers: QuestionAnswer[] }).answers;

  it("is made clean", () => {
    expect(parse([{ options: [2, 0], text: "  a  \nb\u00a0\u3000\nc " }])).toEqual([{ options: [0, 2], text: "a\nb\nc" }]);
    expect(parse([{ options: [], text: "布局 👩‍💻 ✅️" }])).toEqual([{ options: [], text: "布局 👩‍💻 ✅️" }]);
  });

  it.each([
    [[{ options: [-1] }]], [[{ options: ["0"] }]], [[{ options: [0, 0] }]], [[{ text: "a" }]], [[]], [[{ options: [], text: "  " }]],
    [[{ options: [], text: "a\tb" }]], [[{ options: [], text: "a\u001bb" }]], [[{ options: [], text: "a\u202eb" }]],
    [[{ options: [], text: "x".repeat(501) }]], [[{ options: [], text: "Type something else" }]], [[{ options: [], text: "Add notes\nto it" }]],
  ])("%j is refused", (answers) => {
    expect(() => parse(answers)).toThrow(expect.objectContaining({ code: "USAGE" }));
  });

  it.each([
    [[{ options: [3] }]], [[{ options: [0, 1] }]], [[{ options: [0], text: "a" }]], [[{ options: [] }]], [[{ options: [0] }, { options: [0] }]],
  ])("%j does not fit a single select", async (answers) => {
    await show("claude", [question("A")]);
    await expect(send(answers)).rejects.toEqual(expect.objectContaining({ code: "USAGE" }));
    expect(tui.keys).toEqual([]);
  });
});
