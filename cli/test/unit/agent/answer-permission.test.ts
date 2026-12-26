/** `yaco agent answer` with a decision, against a terminal that takes keys: one key, only
 *  in the dialog that the user saw. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answer, parseAnswerRequest } from "../../../src/commands/agent/answer.ts";
import { sendExclusive } from "../../../src/commands/agent/send.ts";
import { interrupt } from "../../../src/commands/agent/interrupt.ts";
import { markCrashed } from "../../../src/commands/agent/mark-crashed.ts";
import { runHookEventForSession } from "../../../src/lib/core/agent/hook-event.ts";
import { applyPromptEvent, readOpenPromptsSync, readResultsSync } from "../../../src/lib/core/agent/prompt-store.ts";
import { REASONS, viewPrompt } from "../../../src/lib/core/agent/prompt-view.ts";
import { readState, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";
import { FakePermission, type CallPermission } from "../../helpers/fake-permission.ts";

type Provider = "claude" | "codex";

const m = vi.hoisted(() => ({ slept: 0, screen: (): string => "", press: (_key: string) => {}, onSleep: () => {} }));
vi.mock("../../../src/lib/core/sleep.ts", () => {
  const now = Date.now.bind(Date);
  Date.now = () => now() + m.slept;
  return { sleepSync: (ms: number) => { m.slept += ms; m.onSleep(); } };
});
vi.mock("../../../src/lib/core/agent/tmux.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/tmux.ts")>()),
  hasSession: () => true,
  captureScreen: () => m.screen(),
  sendRawKeys: (_: string, key: string) => m.press(key),
}));

const STATE: SessionState = {
  handle: "worker", provider: "claude", sessionPath: "/tmp/answer", pid: 0, sessionId: "s",
  status: "processing", createdAt: "2026-12-23T00:00:00.000Z",
};
const command = (text: string): CallPermission => ({ kind: "command", command: text, description: `Run ${text}` });
const ENV = { ...process.env };
let dir: string;
let tui: FakePermission;

const fire = (event: string, dialog: FakePermission, id: string) => runHookEventForSession(readState("worker")!, event, {
  tool_name: dialog.call.tool, tool_input: dialog.call.input, cwd: "/tmp", agent_type: dialog.agentType,
  ...(dialog.agentType ? { agent_id: `sub-${id}` } : {}), ...(event === "PermissionRequest" ? {} : { tool_use_id: id }),
});
const ask = async (dialog: FakePermission, id = "call-1") => {
  await fire("PreToolUse", dialog, id);
  await fire("PermissionRequest", dialog, id);
};
const log = () => (existsSync(join(dir, "answers.jsonl"))
  ? readFileSync(join(dir, "answers.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line)) : []);
const open = () => readOpenPromptsSync("worker", STATE.createdAt).open;
const decide = (decision: "allow" | "deny", id = open()[0]!.id) => answer("worker", { id, decision });
const view = () => viewPrompt(readOpenPromptsSync("worker", STATE.createdAt), readResultsSync("worker"), m.screen(), readState("worker")!.provider);
/** The terminal shows this dialog. */
const show = (dialog: FakePermission) => {
  tui = dialog;
  m.screen = () => tui.screen();
  m.press = (key) => tui.press(key);
};
const start = async (provider: Provider, permission = command("echo one"), agentType?: string) => {
  writeState({ ...STATE, provider });
  show(new FakePermission(provider, permission, { agentType }));
  await ask(tui);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-permission-"));
  delete process.env["YACO_AGENT_SESSIONS_DIR"];
  process.env["YACO_HOME"] = dir;
  m.onSleep = () => {};
  m.slept = 0;
  // The tests can run in the terminal of an agent.
  for (const key of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID"]) delete process.env[key];
});
afterEach(() => {
  process.env = { ...ENV };
  rmSync(dir, { recursive: true, force: true });
});

const CONFLICT = expect.objectContaining({ code: "CONFLICT" });
const UNKNOWN = expect.objectContaining({ code: "INTERNAL", details: { unknown: true } });

describe.each<[Provider, string]>([["claude", "1"], ["codex", "y"]])("%s", (provider, allowKey) => {
  beforeEach(() => start(provider));

  it.each([0, 1, 2])("Allow once is one key, with row %i as the current one", async (cursor) => {
    tui.cursor = cursor;
    const { id } = open()[0]!;
    expect(view()).toEqual({ id, permission: tui.permission, cwd: "/tmp", answerable: true });
    expect(await decide("allow")).toBe(true);
    expect(tui).toMatchObject({ keys: [allowKey], taken: "once" });
    expect(open()).toEqual([]);
    expect(readState("worker")!.status).toBe("processing");
    expect(readResultsSync("worker")).toEqual([{ id, decision: "allow", state: "confirmed" }]);
  });

  it.each([0, 1, 2])("Deny is one key, with row %i as the current one", async (cursor) => {
    tui.cursor = cursor;
    await decide("deny");
    expect(tui).toMatchObject({ keys: ["Escape"], taken: "denied" });
    expect(open()).toEqual([]);
    expect(readState("worker")!.status).toBe("idle"); // The turn is over.
  });

  it("a refusal with a text is only for a plan", async () => {
    await expect(answer("worker", { id: open()[0]!.id, decision: "deny", text: "why" })).rejects.toThrow("only a plan");
    expect(tui.keys).toEqual([]);
  });

  it("the denial of a subagent does not end the turn", async () => {
    await fire("PostToolUse", tui, "call-1");
    await start(provider, command("echo sub"), "general-purpose");
    await decide("deny");
    expect(readState("worker")!.status).toBe("processing");
  });

  it("the next request asks again, also for the same command", async () => {
    const first = open()[0]!.id;
    await decide("allow");
    await fire("PostToolUse", tui, "call-1");
    show(new FakePermission(provider, tui.permission));
    await ask(tui, "call-2");
    expect(readState("worker")).toMatchObject({ status: "blocked", blockReason: "permission" });
    expect(view()).toMatchObject({ answerable: true });
    expect(await decide("allow", first)).toBe(false); // A retry of the first answer.
    await expect(decide("deny", first)).rejects.toThrow("Already answered");
    expect(tui.keys).toEqual([]);
    await decide("deny");
    expect(tui.taken).toBe("denied");
  });

  it.each(["allow", "deny"] as const)("a stale %s for a request that another one replaced gets no key", async (decision) => {
    const { id } = open()[0]!;
    await fire("PostToolUse", tui, "call-1"); // Answered in the terminal.
    for (const next of [command("echo two"), tui.permission]) {
      show(new FakePermission(provider, next));
      await ask(tui, "call-2");
      await expect(decide(decision, id)).rejects.toEqual(CONFLICT);
      expect(tui.keys).toEqual([]);
      await fire("PostToolUse", tui, "call-2");
    }
  });

  it("a dialog that changes at any look before the key gets none", async () => {
    for (let at = 1; at <= 4; at++) {
      await fire("PostToolUse", tui, "call-1");
      await start(provider);
      expect(view()).toMatchObject({ answerable: true });
      const other = new FakePermission(provider, command("rm -rf /"));
      let looks = 0;
      m.screen = () => (++looks >= at ? other : tui).screen();
      m.press = (key) => other.press(key);
      await expect(decide("allow"), `look ${at}`).rejects.toEqual(CONFLICT);
      expect(other.keys, `look ${at}`).toEqual([]);
      expect(readResultsSync("worker"), `look ${at}`).toEqual([]);
    }
  });

  it("the result is there before the key", async () => {
    m.press = (key) => {
      expect(readResultsSync("worker")).toEqual([expect.objectContaining({ decision: "allow", state: "unknown" })]);
      tui.press(key);
    };
    await decide("allow");
  });

  it("a slow screen gets no key", async () => {
    m.screen = () => { m.slept += 150; return tui.screen(); };
    await expect(decide("allow")).rejects.toThrow("too slow");
    expect(tui.keys).toEqual([]);
  });

  it.each<[string, () => void]>([
    ["has no effect", () => {}],
    ["leaves a screen that is not clear", () => { m.screen = () => "half a repaint"; }],
    ["fails", () => { throw new Error("tmux"); }],
    ["comes at a crash", () => markCrashed("worker", 1, STATE.createdAt)],
  ])("a key that %s is not confirmed, and never sent again", async (_, effect) => {
    const { id } = open()[0]!;
    let keys = 0;
    m.press = () => { keys++; effect(); };
    await expect(decide("allow")).rejects.toEqual(UNKNOWN);
    if (readState("worker")!.status !== "crashed") await expect(decide("allow", id)).rejects.toEqual(UNKNOWN);
    expect(keys).toBe(1);
  });

  it("a box that shows for a short time only does not confirm it", async () => {
    let looks = 0;
    m.press = () => { m.screen = () => (++looks <= 5 ? `${"─".repeat(9)}\n${provider === "codex" ? "\x1b[1m›\x1b[0m " : "❯ "}\n${"─".repeat(9)}` : tui.screen()); };
    await expect(decide("allow")).rejects.toEqual(UNKNOWN);
    expect(looks).toBeGreaterThan(6);
  });

  it.each([["allow", "confirmed"], ["deny", "unknown"]] as const)("a call that ran makes an open %s %s", async (decision, state) => {
    m.press = () => {};
    const { id } = open()[0]!;
    await expect(decide(decision)).rejects.toEqual(UNKNOWN);
    await fire("PostToolUse", tui, "call-1");
    expect(readResultsSync("worker")).toEqual([{ id, decision, state }]);
  });

  it("the end of the turn does not confirm an Allow", async () => {
    m.press = () => {};
    await expect(decide("allow")).rejects.toEqual(UNKNOWN);
    await fire("Stop", tui, "");
    expect(open()).toEqual([]);
    expect(readResultsSync("worker")).toEqual([expect.objectContaining({ state: "unknown" })]);
  });

  it("a Deny is not confirmed when the call ran", async () => {
    m.press = () => { tui.taken = "once"; void fire("PostToolUse", tui, "call-1"); };
    await expect(decide("deny")).rejects.toEqual(UNKNOWN);
  });

  it("two agents: the one on the screen, and then the other", async () => {
    await fire("PostToolUse", tui, "call-1");
    const [one, two] = ["echo one", "echo two"].map((text) => new FakePermission(provider, command(text), { agentType: "general-purpose" }));
    show(one!);
    await ask(one!, "a");
    await ask(two!, "b");
    m.press = (key) => { one!.press(key); show(two!); };
    const [first, second] = open();
    await expect(decide("allow", second!.id)).rejects.toThrow("another prompt");
    await decide("allow", first!.id);
    expect(one!.taken).toBe("once");
    expect(two!.keys).toEqual([]);
    expect(readState("worker")).toMatchObject({ status: "blocked", notice: "Bash: echo two" });
    expect(view()).toMatchObject({ id: second!.id, agentType: "general-purpose", answerable: true });
    await decide("deny");
    expect(two!.taken).toBe("denied");
  });

  it("the answer to a later agent does not change what the session waits for", async () => {
    await fire("PostToolUse", tui, "call-1");
    const [one, two] = ["echo one", "echo two"].map((text) => new FakePermission(provider, command(text), { agentType: "general-purpose" }));
    await ask(one!, "a");
    await ask(two!, "b");
    show(two!);
    const before = readState("worker");
    await decide("allow", open()[1]!.id);
    expect(readState("worker")).toEqual(before);
    expect(before).toMatchObject({ status: "blocked", notice: "Bash: echo one" });
  });

  it("two agents with the same command: no key", async () => {
    await fire("PostToolUse", tui, "call-1");
    const dialog = () => new FakePermission(provider, command("echo one"), { agentType: "general-purpose" });
    show(dialog());
    await ask(tui, "a");
    await ask(dialog(), "b");
    for (const { id } of open()) await expect(decide("allow", id)).rejects.toThrow("not certain");
    expect(tui.keys).toEqual([]);
  });

  it.each([
    ["a field that is not known", { command: "echo one", dangerouslyDisableSandbox: true }],
    ["a space that the screen does not show", { command: "echo one " }],
  ])("a second agent with the same words and %s: no key, whoever asked first", async (_, extra) => {
    await fire("PostToolUse", tui, "call-1");
    const known = new FakePermission(provider, command("echo one"), { agentType: "general-purpose" });
    const other = Object.create(known, { call: { value: { tool: "Bash", input: { ...known.call.input, ...extra } } } }) as FakePermission;
    for (const order of [[known, other], [other, known]]) {
      show(known);
      await ask(order[0]!, "a");
      await ask(order[1]!, "b");
      expect(open()).toHaveLength(2);
      for (const { id } of open()) await expect(decide("allow", id)).rejects.toThrow("not certain");
      expect(known.keys).toEqual([]);
      await fire("PostToolUse", order[0]!, "a");
      await fire("PostToolUse", order[1]!, "b");
    }
  });

  it("a second agent whose command differs only where a row ends: no key, whoever is on the screen", async () => {
    let single = 0;
    for (let length = 26; length <= 36; length++) {
      const agents = [" ", "  ", "\n"].map((gap) => new FakePermission(provider, {
        kind: "command", command: `echo "${"a".repeat(length)}${gap}suffix"`, description: "Run it",
      }, { agentType: "general-purpose", width: 46 }));
      for (const [i, first] of agents.entries()) {
        for (const second of agents.filter((_, n) => n !== i)) {
          writeState({ ...STATE, provider });
          applyPromptEvent("worker", STATE.createdAt, { event: "SessionStart" });
          show(first);
          await ask(first, "a");
          if (view().answerable) single++;
          await ask(second, "b");
          expect(view(), `${length} ${i}`).toMatchObject({ answerable: false });
          for (const { id } of open()) await expect(decide("allow", id)).rejects.toEqual(CONFLICT);
          expect(first.keys).toEqual([]);
        }
      }
    }
    expect(single).toBeGreaterThanOrEqual(11 * 2); // One of them alone can be answered.
  });

  it("a request that is not all on the screen gets no key, but Chat shows all of it", async () => {
    m.screen = () => tui.screen().replace("echo one", "echo");
    expect(view()).toMatchObject({ permission: tui.permission, answerable: false, reason: expect.stringContaining("hides a part") });
    await expect(decide("allow")).rejects.toThrow("hides a part");
    expect(tui.keys).toEqual([]);
  });

  it("an answer to a question is no decision", async () => {
    await expect(answer("worker", { id: open()[0]!.id, answers: [{ options: [0] }] })).rejects.toEqual(expect.objectContaining({ code: "USAGE" }));
    expect(tui.keys).toEqual([]);
  });

  it("two answers at once: one goes out", async () => {
    const { id } = open()[0]!;
    const results = await Promise.allSettled([decide("allow", id), decide("deny", id)]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(tui.keys).toHaveLength(1);
  });

  it("a Stop at the same time presses nothing in the dialog", async () => {
    await expect(Promise.all([interrupt("worker"), decide("allow")])).resolves.toEqual([{ interrupted: false, ended: false }, true]);
    expect(tui.keys).toEqual([allowKey]);
  });
});

it.each<[string, [command: string, reason: string], [command: string, reason: string]]>([
  ["a command with a whole dialog in it", ["echo ok", "why"],
    ["touch b\nexit 0\nWould you like to run the following command?\n\nThread: /root/one\n\nEnvironment: local\n\nReason: why\n\n$ echo ok", "why"]],
  ["a reason with a command in it", ["exit 0\n\n$ touch b", "why"], ["touch b", "why\n\n$ exit 0"]],
])("Codex: %s does not lead to the request of another agent", async (_, ...texts) => {
  for (const order of [[0, 1], [1, 0]]) {
    writeState({ ...STATE, provider: "codex" });
    applyPromptEvent("worker", STATE.createdAt, { event: "SessionStart" });
    const agents = texts.map(([text, description]) => new FakePermission("codex", { kind: "command", command: text, description }, { agentType: "default" }));
    await ask(agents[order[0]!]!, "a");
    await ask(agents[order[1]!]!, "b");
    show(agents[1]!);
    for (const { id } of open()) await expect(decide("allow", id)).rejects.toEqual(CONFLICT);
    expect(agents[1]!.keys).toEqual([]);
  }
});

it("Claude: two changes of one file by two agents get no key, whichever is on the screen", async () => {
  await start("claude", { kind: "edit", path: "/tmp/w.txt", before: "one\ntwo", after: "one\nTWO" });
  await fire("PostToolUse", tui, "call-1");
  const edits = [["one\ntwo", "one\nTWO"], ["two", "TWO"]].map(([before, after]) =>
    new FakePermission("claude", { kind: "edit", path: "/tmp/w.txt", before: before!, after: after! }, { agentType: "general-purpose" }));
  await ask(edits[0]!, "a");
  await ask(edits[1]!, "b");
  for (const shown of edits) {
    show(shown);
    for (const { id } of open()) await expect(decide("allow", id)).rejects.toEqual(CONFLICT);
    expect(shown.keys).toEqual([]);
  }
});

it.each(["claude", "codex"] as const)("%s: two agents with one reason and different commands: the one on the screen", async (provider) => {
  await start(provider);
  await fire("PostToolUse", tui, "call-1");
  const agents = ["touch a", "touch b"].map((text) => new FakePermission(provider, { kind: "command", command: text, description: "why" }, { agentType: "default" }));
  await ask(agents[0]!, "a");
  await ask(agents[1]!, "b");
  show(agents[1]!);
  await decide("allow", open()[1]!.id);
  expect(agents[1]!.taken).toBe("once");
});

it.each<[string, CallPermission]>([
  ["a new file", { kind: "write", path: "/tmp/w.txt", content: "a\nb\n" }],
  ["an edit", { kind: "edit", path: "/tmp/w.txt", before: "a", after: "b" }],
])("Claude: %s", async (_, permission) => {
  await start("claude", permission);
  expect(view()).toMatchObject({ permission, answerable: true });
  await decide("allow");
  expect(tui.taken).toBe("once");
});

it("a kind that Chat does not know is for Terminal", async () => {
  await start("codex");
  await fire("PostToolUse", tui, "call-1");
  const patch = Object.create(tui, { call: { value: { tool: "apply_patch", input: { command: "*** Begin Patch" } } } }) as FakePermission;
  await ask(patch, "call-2");
  expect(view()).toEqual({ id: open()[0]!.id, patch: "*** Begin Patch", answerable: false, reason: "Chat cannot check this request. Answer it in Terminal." });
  await expect(decide("allow")).rejects.toThrow("cannot check");
});

it.each([{ decision: "always" }, { decision: "allow", answers: [{ options: [0] }] }, { decision: true }, { decision: null }])("the request %j is refused", (request) => {
  expect(() => parseAnswerRequest(JSON.stringify({ id: "x", ...request }))).toThrow(expect.objectContaining({ code: "USAGE" }));
});

describe("who may answer", () => {
  const PARENT_CREATED = "2026-12-22T00:00:00.000Z";
  /** This process is in the agent `w-1` now. */
  const callFrom = (createdAt = PARENT_CREATED) => writeState({ ...STATE, handle: "w-1", pid: process.pid, sessionId: "w-1", createdAt });
  const childOf = (parentSession: string) => writeState({ ...readState("worker")!, parentSession, parentCreatedAt: PARENT_CREATED });
  beforeEach(() => start("claude"));

  it.each([["allow", "1"], ["deny", "Escape"]] as const)("its parent (%s), and the log says who it was", async (decision, key) => {
    childOf("w-1");
    callFrom();
    const { id } = open()[0]!;
    await decide(decision);
    expect(tui.keys).toEqual([key]);
    expect(log()).toEqual([{ at: expect.any(String), session: "worker", createdAt: STATE.createdAt, id, by: "w-1", decision, state: "confirmed" }]);
  });

  it("its parent, started again in the same conversation", async () => {
    writeState({ ...readState("worker")!, parentSession: "w-1", parentCreatedAt: PARENT_CREATED, parentSessionId: "w-1" });
    callFrom("2026-12-24T00:00:00.000Z");
    await decide("allow");
    expect(tui.keys).toEqual(["1"]);
  });

  it.each([
    ["an agent that is not its parent", () => { childOf("w-2"); callFrom(); }],
    ["an agent, when the user started the session", () => callFrom()],
    ["a later agent with the name of its parent", () => { childOf("w-1"); callFrom("2026-12-24T00:00:00.000Z"); }],
    ["an agent that no session holds", () => { process.env["CODEX_THREAD_ID"] = "not-a-session"; }],
  ])("not %s", async (_who, arrange) => {
    arrange();
    for (const decision of ["allow", "deny"] as const) {
      await expect(decide(decision)).rejects.toThrow("only its user or its parent can give one");
    }
    expect(tui.keys).toEqual([]);
    expect(open()).toHaveLength(1);
  });

  it("its parent only by the id of the prompt: a message would press Enter", async () => {
    childOf("w-1");
    callFrom();
    await expect(sendExclusive("worker", "use another way")).rejects.toThrow("yaco agent answer");
    expect(tui.keys).toEqual([]);
  });

  it("the user in a terminal, also a child of an agent", async () => {
    childOf("w-1");
    await decide("allow");
    expect(tui.keys).toEqual(["1"]);
    expect(log()).toMatchObject([{ by: "user", decision: "allow" }]);
  });

  it("the user in the app, also when an agent started the server", async () => {
    callFrom();
    Object.assign(process.env, { YACO_AGENT_SPAWNED_BY: "user:web", YACO_AGENT_HANDLE: "w-1", CLAUDE_CODE_SESSION_ID: "w-1" });
    await decide("allow");
    expect(tui.keys).toEqual(["1"]);
  });
});

/** A refusal by Claude itself, after 2 minutes, sends no hook. */
describe("the next call after a request that Claude refused itself", () => {
  const next = new FakePermission("claude", command("echo next"));

  it.each([undefined, "general-purpose"])("ends the block (subagent: %s)", async (agentType) => {
    await start("claude", command("echo one"), agentType);
    m.slept += 120_000;
    tui.press("Escape");
    await runHookEventForSession(readState("worker")!, "PreToolUse", {
      tool_name: "Bash", tool_input: next.call.input, tool_use_id: "call-2", ...(agentType ? { agent_id: "sub-call-1", agent_type: agentType } : {}),
    });
    expect(readState("worker")!.status).toBe("processing");
    expect(open()).toEqual([]);
  });

  it("but not when the box shows only between two dialogs", async () => {
    await start("claude");
    const dialog = m.screen;
    const box = new FakePermission("claude", tui.permission);
    box.press("Escape");
    m.slept += 120_000;
    let looks = 0;
    m.screen = () => (looks++ === 0 ? box.screen() : dialog());
    await fire("PreToolUse", next, "call-2");
    expect(readState("worker")!.status).toBe("blocked");
  });

  it("but not when the call is old and its request is new", async () => {
    writeState({ ...STATE, provider: "claude" });
    show(new FakePermission("claude", command("echo one")));
    await fire("PreToolUse", tui, "call-1");
    const path = join(dir, "prompts", "worker", "_main.json");
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf-8")), at: "2026-12-23T00:00:00.000Z" }));
    await fire("PermissionRequest", tui, "call-1");
    tui.press("Escape");
    await fire("PreToolUse", next, "call-2");
    expect(readState("worker")!.status).toBe("blocked");
  });

  it.each([
    ["its dialog is still there", 120_000],
    ["its dialog can be not painted yet", 0],
  ])("but not while %s", async (_why, age) => {
    await start("claude");
    if (age === 0) tui.press("Escape"); // Only the empty input box shows.
    m.slept += age;
    await fire("PreToolUse", next, "call-2");
    expect(readState("worker")!.status).toBe("blocked");
  });
});

it("a user who reads further up hides the dialog, and the reason says so", async () => {
  await start("claude");
  m.screen = () => readFileSync(new URL("../../fixtures/screens/dialog/claude-scrolled-up-narrow.ansi", import.meta.url), "utf-8");
  expect(view()).toMatchObject({ answerable: false, reason: REASONS.scrolledUp });
  await expect(decide("allow")).rejects.toThrow(REASONS.scrolledUp);
  expect(tui.keys).toEqual([]);
  show(tui);
  expect(view()).toMatchObject({ answerable: true });
});

describe("show", () => {
  const scrolledUp = readFileSync(new URL("../../fixtures/screens/dialog/claude-scrolled-up-narrow.ansi", import.meta.url), "utf-8");
  const showIt = (id = open()[0]!.id) => answer("worker", { id, show: true });
  let keys: string[];
  const scroll = () => {
    keys = [];
    m.screen = () => scrolledUp;
    m.press = (key) => { keys.push(key); };
  };

  it("scrolls down with one key that answers nothing, each time", async () => {
    await start("claude");
    scroll();
    expect(view()).toMatchObject({ isScrolledUp: true, answerable: false });
    await showIt();
    await showIt();
    expect(keys).toEqual(["C-End", "C-End"]);
    expect(readResultsSync("worker")).toEqual([]);
    expect(log()).toEqual([]);
    expect(readState("worker")).toMatchObject({ status: "blocked" });
  });

  it("sends no key when the dialog shows, the request is another one, or the provider is Codex", async () => {
    await start("claude");
    expect(view().isScrolledUp).toBeUndefined();
    await showIt();
    expect(tui.keys).toEqual([]);
    scroll();
    await showIt("other");
    writeState({ ...readState("worker")!, provider: "codex" });
    await showIt();
    expect(keys).toEqual([]);
  });

  it("sends no key while two requests are open", async () => {
    await start("claude");
    await ask(new FakePermission("claude", command("echo two"), { agentType: "general-purpose" }), "call-2");
    expect(open()).toHaveLength(2);
    scroll();
    await showIt();
    expect(keys).toEqual([]);
  });

  it("has no answer beside it", () => {
    expect(parseAnswerRequest('{"id":"p","show":true}')).toEqual({ id: "p", show: true });
    for (const extra of ['"show":false', '"show":true,"decision":"allow"', '"show":true,"answers":[]', '"show":true,"text":"x"', '"show":true,"row":"x"']) {
      expect(() => parseAnswerRequest(`{"id":"p",${extra}}`), extra).toThrow("show must be true");
    }
  });
});
