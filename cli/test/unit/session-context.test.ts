/** The model and context of a session: what each record says, and what a page carries. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { open } from "node:fs/promises";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionState } from "../../src/lib/core/agent/model.ts";
import { readChatPage, shownMode, type ChatCursor } from "../../src/lib/core/agent/providers/transcript.ts";
import { parseClaudeLine, parseCodexLine } from "../../src/lib/core/agent/providers/transcript-items.ts";
import { encodeClaudeCwd } from "../../src/lib/core/project/encode.ts";

const M = 1_000_000;
/** After the start of the session of the page tests. */
const timestamp = "2026-12-20T10:00:00.000Z";
const MB = 1024 * 1024;

const claudeAnswer = (used: number, model = "claude-opus-5-6", extra: object = {}): object => ({
  type: "assistant", effort: "medium", ...extra,
  message: {
    model, content: [],
    usage: { input_tokens: 2, cache_creation_input_tokens: 98, cache_read_input_tokens: used - 100, output_tokens: 70_000 },
  },
});
const compactBoundary = { type: "system", subtype: "compact_boundary", compactMetadata: { postTokens: 17_700 } };
const turnContext = (model = "gpt-6.3-astra", effort: string | null = "medium", extra: object = {}): object => ({ type: "turn_context", payload: { model, effort, ...extra } });
const claudeMode = (permissionMode: string): object => ({ type: "permission-mode", permissionMode, sessionId: "id-1" });
const tokenCount = (used: number, window: number | null = 258_400): object => ({
  type: "event_msg",
  payload: { type: "token_count", info: { total_token_usage: { total_tokens: 9 * M }, last_token_usage: { total_tokens: used }, model_context_window: window } },
});

describe("Claude records", () => {
  const contextOf = (record: object) => parseClaudeLine(JSON.stringify(record)).context;

  it("an answer has the model, the effort and the input that it was given", () => {
    expect(contextOf(claudeAnswer(410_000, "claude-haiku-4-5-20251001"))).toEqual({
      model: "claude-haiku-4-5", effort: "medium", tokens: { used: 410_000, window: null, left: null },
    });
  });
  it("an answer without an effort says that there is none", () => {
    expect(contextOf(claudeAnswer(1000, "claude-haiku-4-5", { effort: undefined })).effort).toBeNull();
  });
  it("a compact makes the number unknown", () => {
    expect(contextOf(compactBoundary)).toEqual({ tokens: null });
  });
  it.each([
    ["bypassPermissions", { text: "bypass permissions on", tone: "bypass" }],
    ["dontAsk", { text: "don't ask on", tone: "bypass" }],
    ["acceptEdits", { text: "accept edits on", tone: "edits" }],
    ["auto", { text: "auto mode on", tone: "auto" }],
    ["plan", { text: "plan mode on", tone: "plan" }],
    ["default", null],
    ["a new one", null],
  ])("the mode %s", (id, mode) => {
    expect(contextOf(claudeMode(id))).toEqual({ mode });
    expect(contextOf({ type: "user", permissionMode: id, message: { content: "hi" } })).toEqual({ mode });
  });
  it.each([
    ["Set model to `Sonnet 5.6` for this session only with `xhigh` effort", { model: "claude-sonnet-5-6", effort: "xhigh" }],
    ["Set model to `Haiku 5` and saved as your default for new sessions", { model: "claude-haiku-5" }],
    ["Set model to `something new` for this session only", { model: "something new" }],
    ["Set effort level to high (this session only): Comprehensive implementation", { effort: "high" }],
    ["Kept model as `Haiku 5.5`", {}],
    ["Wrote: Set model to `Haiku 5.5`", {}],
  ])("the answer of a command: %s", (text, context) => {
    expect(contextOf({ type: "user", message: { content: `<local-command-stdout>${text}</local-command-stdout>` } })).toEqual(context);
    expect(contextOf({ type: "user", message: { content: text } })).toEqual({});
  });
  it("each record says where the agent works, and one of a subagent does not", () => {
    expect(contextOf({ type: "user", cwd: "/work/a", timestamp, message: { content: "hi" } })).toEqual({ cwd: { path: "/work/a", ts: timestamp } });
    expect(contextOf({ ...compactBoundary, cwd: "/work/a", timestamp })).toEqual({ cwd: { path: "/work/a", ts: timestamp }, tokens: null });
    expect(contextOf({ type: "user", cwd: "/work/a", timestamp, isSidechain: true })).toEqual({});
    expect(contextOf({ type: "user", cwd: "work/a", timestamp })).toEqual({});
  });
  it.each([
    ["a subagent", claudeAnswer(1000, "claude-haiku-4-5", { isSidechain: true })],
    ["an error of the API", claudeAnswer(1000, "<synthetic>")],
    ["an answer with no usage", { type: "assistant", message: { model: "claude-opus-5-6", content: [] } }],
    ["a user", { type: "user", message: { content: "hi" } }],
  ])("%s says nothing", (_name, record) => {
    expect(contextOf(record)).toEqual({});
  });
});

describe("the mode in the footer of Claude", () => {
  const box = readFileSync(new URL("../fixtures/screens/box/claude-empty-wide.ansi", import.meta.url), "utf-8");
  const withMode = (text: string) => box.replace("manual mode on", text);
  it.each([
    ["manual mode on", null],
    ["plan mode on (shift+tab to cycle)", { text: "plan mode on", tone: "plan" }],
    ["accept edits on", { text: "accept edits on", tone: "edits" }],
    ["auto mode on", { text: "auto mode on", tone: "auto" }],
    ["something new on", undefined],
    ["paste again to expand", undefined],
  ])("%s", (text, mode) => {
    expect(withMode(text)).toContain(text);
    expect(shownMode(withMode(text), "claude")).toEqual(mode);
  });
  it("is not known below a dialog, and Codex has it in its log", () => {
    expect(shownMode(`Do you want this?\n  ⏸ plan mode on\n`, "claude")).toBeUndefined();
    expect(shownMode(box, "codex")).toBeUndefined();
  });
});

describe("Codex records", () => {
  const contextOf = (record: object) => parseCodexLine(JSON.stringify(record)).context;

  it("a turn has the model and the effort", () => {
    expect(contextOf(turnContext())).toEqual({ model: "gpt-6.3-astra", effort: "medium" });
    expect(contextOf(turnContext("gpt-7", null))).toEqual({ model: "gpt-7", effort: null });
  });
  it.each([
    ["danger-full-access", { text: "Full Access", tone: "bypass" }],
    ["read-only", { text: "Read Only", tone: "read" }],
    ["workspace-write", null],
  ])("the sandbox %s", (type, mode) => {
    expect(contextOf({ ...turnContext("gpt-7", null, { cwd: "/work/a", sandbox_policy: { type } }), timestamp })).toEqual({ model: "gpt-7", effort: null, cwd: { path: "/work/a", ts: timestamp }, mode });
  });
  describe("a change between two turns", () => {
    const settings = (permission_profile: object, mode = "default") => contextOf({
      type: "event_msg",
      payload: { type: "thread_settings_applied", thread_settings: { model: "gpt-6-luna", reasoning_effort: "high", cwd: "/work/a", permission_profile, collaboration_mode: { mode } } },
    });
    const managed = (...access: string[]) => ({ type: "managed", file_system: { type: "restricted", entries: access.map((a) => ({ path: {}, access: a })) } });
    it.each([
      ["full access", { type: "disabled" }, { text: "Full Access", tone: "bypass" }],
      ["read only", managed("read"), { text: "Read Only", tone: "read" }],
      ["the workspace", managed("read", "write"), null],
      ["a new profile", { type: "new" }, null],
    ])("%s", (_name, profile, mode) => {
      expect(settings(profile)).toEqual({ model: "gpt-6-luna", effort: "high", mode });
    });
    it("the plan mode comes before the sandbox, also in the record of a turn", () => {
      const mode = { text: "Plan mode", tone: "plan" };
      expect(settings({ type: "disabled" }, "plan").mode).toEqual(mode);
      expect(contextOf(turnContext("gpt-7", null, { sandbox_policy: { type: "read-only" }, collaboration_mode: { mode: "plan" } })).mode).toEqual(mode);
    });
  });
  // Pairs read from the status line of Codex 0.180.0.
  it.each([
    [36_597, 258_400, 90],
    [87_223, 258_400, 69],
    [148_177, 258_400, 45],
    [194_934, 258_400, 26],
    [81_196, 380_000, 81],
    [5_000, 258_400, 100],
    [300_000, 258_400, 0],
  ])("%i of %i tokens is %i%% left, as the TUI counts it", (used, window, left) => {
    expect(contextOf(tokenCount(used, window))).toEqual({ tokens: { used, window, left } });
  });
  it("gives no percent without a window", () => {
    expect(contextOf(tokenCount(50_000, null))).toEqual({ tokens: { used: 50_000, window: null, left: null } });
  });
  it.each(["unknown", [380_000], -1, 1.5])("a window of %j is not known", (window) => {
    expect(contextOf(tokenCount(50_000, window as number))).toEqual({ tokens: { used: 50_000, window: null, left: null } });
  });
  it.each(["9", -5, null])("a count of %j says nothing", (used) => {
    expect(contextOf(tokenCount(used as number))).toEqual({});
  });
  it("a count of the rate limits only says nothing", () => {
    expect(contextOf({ type: "event_msg", payload: { type: "token_count", info: null } })).toEqual({});
  });
});

describe("pages", () => {
  const CWD = "/work/demo";
  let home: string;
  let previousHome: string | undefined;

  beforeEach(() => {
    previousHome = process.env.HOME;
    home = mkdtempSync(join(tmpdir(), "yaco-context-"));
    process.env.HOME = home;
    settings({ modelSettings: { "claude-opus-5-6": { autoCompactWindow: M } } });
  });
  afterEach(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  });

  function settings(value: object | string): void {
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "settings.json"), typeof value === "string" ? value : JSON.stringify(value));
  }
  const text = (records: object[]): string => records.map((record) => `${JSON.stringify(record)}\n`).join("");
  const user = { type: "user", message: { content: "hi" } };
  const noise = (bytes: number): object => ({ type: "noise", blob: "n".repeat(bytes) });

  async function pageOf(provider: "claude" | "codex", log: string, cursor?: ChatCursor, state: Partial<SessionState> = {}) {
    const dir = provider === "claude"
      ? join(home, ".claude", "projects", encodeClaudeCwd(CWD))
      : join(home, ".codex", "sessions", "2026", "12", "20");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, provider === "claude" ? "id-1.jsonl" : "rollout-2026-12-20T00-00-00-id-1.jsonl"), log);
    const session = { handle: "demo", provider, sessionPath: CWD, pid: 1, sessionId: "id-1", status: "idle", createdAt: "2026-12-20T00:00:00Z", ...state };
    const result = await readChatPage(session as SessionState, cursor);
    if (!result.ok) throw new Error(result.message);
    expect(result.value.logId).not.toBeNull();
    return result.value;
  }
  /** Without the background work, which `background.test.ts` has, and what comes from the state. */
  const contextOf = async (...args: Parameters<typeof pageOf>) => {
    const { background, running, place, process: _process, compacting: _compacting, ...context } = (await pageOf(...args)).context;
    return { ...context, ...(place && { place }) };
  };

  it.each([
    ["claude-fable-5-2", "Fable 5.2"],
    ["claude-opus-5", "Opus 5"],
    ["claude-haiku-4-5-20251001", "Haiku 4.5"],
    ["some/gateway-model", "some/gateway-model"],
  ])("%s is shown as %s", async (id, model) => {
    expect((await contextOf("claude", text([claudeAnswer(1000, id)]))).model).toBe(model);
  });

  it.each([
    ["for the model", { autoCompactWindow: 200_000, modelSettings: { "claude-opus-5-6": { autoCompactWindow: 500_000 } } }, 500_000, 80],
    ["for all models", { autoCompactWindow: 200_000, modelSettings: { "claude-opus-5-5": { autoCompactWindow: M } } }, 200_000, 50],
    ["that is smaller than the tokens", { autoCompactWindow: 100_000 }, 100_000, 0],
    ["of another model only", { modelSettings: { "claude-opus-5-5": { autoCompactWindow: M } } }, null, null],
    ["auto, over one for all models", { autoCompactWindow: M, modelSettings: { "claude-opus-5-6": { autoCompactWindow: "auto" } } }, null, null],
    ["too small to be one", { autoCompactWindow: 200 }, null, null],
    ["in a file that does not parse", "{", null, null],
  ])("the window of Claude is the setting: one %s", async (_name, value, window, left) => {
    settings(value);
    expect((await contextOf("claude", text([claudeAnswer(100_000)]))).tokens).toEqual({ used: 100_000, window, left });
  });

  it("without settings the window is not known", async () => {
    rmSync(join(home, ".claude", "settings.json"));
    expect((await contextOf("claude", text([claudeAnswer(100_000)]))).tokens).toEqual({ used: 100_000, window: null, left: null });
  });

  it("the newest record wins, read backward and forward", async () => {
    const log = text([claudeAnswer(100_000, "claude-fable-5-2"), user, claudeAnswer(200_000), user]);
    const newest = { model: "Opus 5.6", effort: "medium", tokens: { used: 200_000, window: M, left: 80 } };
    expect(await contextOf("claude", log)).toEqual(newest);
    expect(await contextOf("claude", log, { after: 0 })).toEqual(newest);
  });

  it("after a compact the old number is gone and the model stays, until the next answer", async () => {
    const before = [claudeAnswer(900_000), compactBoundary, user];
    expect(await contextOf("claude", text(before))).toEqual({ model: "Opus 5.6", effort: "medium", tokens: null });
    expect((await contextOf("claude", text([...before, claudeAnswer(30_000)]))).tokens).toEqual({ used: 30_000, window: M, left: 97 });
    const compacting = [turnContext(), tokenCount(200_000), { type: "compacted", payload: {} }];
    expect((await contextOf("codex", text(compacting))).tokens).toBeNull();
    const old = text(compacting.slice(0, 2)).length;
    expect(await contextOf("codex", text(compacting), { after: old })).toEqual({ tokens: null });
    const compact = [
      ...compacting, turnContext(), tokenCount(21_881),
      { type: "event_msg", payload: { type: "item_completed", item: { type: "ContextCompaction", id: "c" } } },
    ];
    expect((await contextOf("codex", text(compact))).tokens).toEqual({ used: 21_881, window: 258_400, left: 96 });
  });

  it("the newest page finds a model and a number from before its start", async () => {
    const turns = Array.from({ length: 200 }, () => user);
    expect((await contextOf("claude", text([claudeAnswer(410_000), ...turns]))).tokens?.left).toBe(59);
    const long = text([turnContext(), noise(3 * MB), tokenCount(87_223), noise(MB)]);
    expect(await contextOf("codex", long)).toEqual({
      model: "gpt-6.3-astra", effort: "medium", tokens: { used: 87_223, window: 258_400, left: 69 },
    });
  });

  it("and that look adds nothing to the page", async () => {
    const line = text([user]).length;
    const log = text([claudeAnswer(410_000), ...Array.from({ length: 200 }, () => user)]);
    const page = await pageOf("claude", log);
    expect(page.items).toHaveLength(60);
    expect(page).toMatchObject({ start: log.length - 60 * line, end: log.length });
  });

  it("a number from before the page does not take the place of a newer one", async () => {
    const notice = { type: "event_msg", payload: { type: "error", message: "again" } };
    const log = text([turnContext(), tokenCount(36_597), ...Array.from({ length: 100 }, () => notice), tokenCount(87_223)]);
    expect(await contextOf("codex", log)).toMatchObject({ model: "gpt-6.3-astra", tokens: { used: 87_223 } });
  });

  it("but reads no more than 8 MB for them", async () => {
    const far = [turnContext(), ...Array.from({ length: 10 }, () => noise(MB)), tokenCount(87_223)];
    expect(await contextOf("codex", text(far))).toEqual({ tokens: { used: 87_223, window: 258_400, left: 69 } });
  });

  /** A page, and the bytes that its read takes from the disk. */
  async function reading<T>(readPage: () => Promise<T>): Promise<{ page: T; bytes: number }> {
    const probe = await open(process.execPath, "r");
    const read = vi.spyOn(Object.getPrototypeOf(probe) as typeof probe, "read");
    await probe.close();
    const page = await readPage();
    const bytes = await Promise.all(read.mock.results.map(async ({ value }) => (await value).bytesRead as number));
    read.mockRestore();
    return { page, bytes: bytes.reduce((sum, n) => sum + n, 0) };
  }
  const bytesRead = async (log: string) => (await reading(() => contextOf("codex", log))).bytes;

  it("reads each byte once, also behind a full page or before a large record", async () => {
    const notice = { type: "event_msg", payload: { type: "error", message: "again" } };
    const many = text([turnContext(), ...Array.from({ length: 30_000 }, () => notice), tokenCount(87_223)]);
    expect(await bytesRead(many)).toBe(many.length);
    const large = text([turnContext(), noise(13 * MB), tokenCount(87_223)]);
    expect(await bytesRead(large)).toBeLessThanOrEqual(8 * MB);
  });

  it("a page of what was appended has only what changed, and an older page does not look further back", async () => {
    const head = text([claudeAnswer(410_000)]);
    const log = head + text([user]);
    expect(await contextOf("claude", log, { after: head.length })).toEqual({});
    const many = text([claudeAnswer(410_000), ...Array.from({ length: 200 }, () => user)]);
    expect(await contextOf("claude", many, { before: many.length })).toEqual({});
  });

  it("each read tells the place, also when nothing new says it", async () => {
    const work = join(home, "work");
    mkdirSync(join(work, ".git"), { recursive: true });
    const head = (branch: string) => writeFileSync(join(work, ".git", "HEAD"), `ref: refs/heads/${branch}\n`);
    head("one");
    const turn = { claude: { ...user, cwd: work, timestamp }, codex: { ...turnContext("gpt-7", null, { cwd: work }), timestamp } };
    for (const provider of ["claude", "codex"] as const) {
      const log = text([{ type: "noise", cwd: 1 }, turn[provider], noise(MB)]);
      head("one");
      expect((await contextOf(provider, log)).place).toEqual({ path: work, branch: "one" });
      head("two");
      expect(await contextOf(provider, log, { after: log.length })).toEqual({ place: { path: work, branch: "two" } });
      expect(await contextOf(provider, log, { before: log.length })).not.toHaveProperty("place");
    }
  });

  it("the newest folder and mode win", async () => {
    const log = text([{ ...user, cwd: "/work/a", timestamp, permissionMode: "plan" }, claudeMode("bypassPermissions"), { ...user, cwd: "/work/b", timestamp }]);
    expect(await contextOf("claude", log)).toEqual({ mode: { text: "bypass permissions on", tone: "bypass" }, place: { path: "/work/b", branch: null } });
  });

  it("the default mode is newer than another one before it", async () => {
    const prompt = (permissionMode: string) => ({ ...user, timestamp, permissionMode });
    expect(await contextOf("claude", text([prompt("plan"), prompt("default")]))).toEqual({ mode: null });
    expect(await contextOf("claude", text([prompt("plan"), claudeMode("default")]))).toEqual({ mode: null });
  });

  it("a poll looks no more than 8 MB back for the folder, and then says that it is not known", async () => {
    const turn = { ...turnContext("gpt-7", null, { cwd: "/work/a" }), timestamp };
    const poll = async (...later: object[]) => {
      const log = text([turn, ...later]);
      const { page, bytes } = await reading(() => pageOf("codex", log, { after: log.length }));
      expect(bytes).toBeLessThanOrEqual(8 * MB + 1);
      return page.context.place;
    };
    expect(await poll(noise(5 * MB))).toEqual({ path: "/work/a", branch: null });
    expect(await poll(noise(20 * MB))).toBeNull();
    expect(await poll(...Array.from({ length: 10 }, () => noise(MB)))).toBeNull();
  });

  it("after a resume the folder is that of the session and the mode is not known, until the next record", async () => {
    const old = { ...user, cwd: "/work/a", timestamp: "2026-12-19T10:00:00.000Z" };
    const log = text([claudeMode("plan"), old]);
    const resumed = { mode: null, place: { path: CWD, branch: null } };
    expect(await contextOf("claude", log)).toEqual(resumed);
    // A poll names the process, and the caller drops the mode of another one.
    const poll = (await pageOf("claude", log, { after: log.length })).context;
    expect(poll).toEqual({ process: "2026-12-20T00:00:00Z", compacting: false, place: resumed.place, background: null, running: null });
    // An old prompt that the caller has not read, and then a new one.
    const unread = [{ ...old, permissionMode: "plan" }, claudeMode("plan")];
    expect((await contextOf("claude", text(unread), { after: 0 })).mode).toBeNull();
    const read = text(unread.slice(0, 1)).length;
    expect((await contextOf("claude", text(unread), { after: read })).mode).toBeNull();
    const noFolder = [{ type: "queue-operation", timestamp: old.timestamp }, claudeMode("plan")];
    expect((await contextOf("claude", text(noFolder), { after: text(noFolder.slice(0, 1)).length })).mode).toBeNull();
    const own = [{ ...user, cwd: "/work/a", timestamp }, claudeMode("plan")];
    expect((await contextOf("claude", text(own), { after: text(own.slice(0, 1)).length })).mode?.text).toBe("plan mode on");
    expect((await contextOf("claude", text([...unread, { ...user, timestamp, permissionMode: "auto" }]), { after: 0 })).mode?.text).toBe("auto mode on");
    // A record of the new process that names no mode, and a mode that has no time.
    expect((await contextOf("claude", log + text([{ ...compactBoundary, cwd: "/work/a", timestamp }]))).mode).toBeNull();
    expect((await contextOf("claude", text([old, claudeMode("plan"), { ...compactBoundary, timestamp }]))).mode).toBeNull();
    expect((await contextOf("claude", text([old, { ...user, timestamp }, claudeMode("plan")]))).mode?.text).toBe("plan mode on");
    const next = text([{ ...old, timestamp, permissionMode: "acceptEdits" }]);
    expect(await contextOf("claude", log + next)).toEqual({ mode: { text: "accept edits on", tone: "edits" }, place: { path: "/work/a", branch: null } });
  });

  it("each newest page says if a compaction runs, so that an old one does not stay", async () => {
    const log = text([claudeAnswer(1000)]);
    const running = async (state: Partial<SessionState>, cursor?: ChatCursor) => (await pageOf("claude", log, cursor, state)).context.compacting;
    expect(await running({ compacting: true })).toBe(true);
    expect(await running({ compacting: true }, { after: log.length })).toBe(true);
    expect(await running({}, { after: log.length })).toBe(false);
  });

  it("a session with no answer yet has none", async () => {
    expect(await contextOf("claude", text([user]))).toEqual({});
    expect(await contextOf("codex", "")).toEqual({});
  });
});
