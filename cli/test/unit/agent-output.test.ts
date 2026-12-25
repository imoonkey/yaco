/** CLI contract + unit tests for the agent output surfaces:
 *  `output-cursor` and the persistent `output-follow` NDJSON stream.
 *
 *  The follower, classifiers, and cursor resolution are exercised in-process
 *  (fast, deterministic via an injected clock). The help envelopes and one
 *  end-to-end stream spawn the real entry (`src/main.ts`) to assert the
 *  dispatcher's behavior — a success envelope for `--help`, and raw NDJSON
 *  frames (no wrapping envelope) for an actual follow. */

import { describe, it, expect } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  claudeOutput,
  codexOutput,
  decodeCursorToken,
  encodeCursorToken,
  readLines,
  turnStateFromTranscript,
} from "../../src/lib/core/agent/providers/output.ts";
import { followOutput, type FollowFrame } from "../../src/lib/core/agent/providers/follow.ts";
import {
  parseByteOffset,
  parseOutputFollowArgs,
  parseTimeoutMs,
  resolveSendWaitOrigin,
  runOutputCursor,
  runOutputFollow,
  waitForAgentCompletion,
} from "../../src/commands/agent/output.ts";
import { parseWaitArgs } from "../../src/commands/agent/wait.ts";
import { readState, renameState, writeState } from "../../src/lib/core/agent/session-state.ts";
import { CliError } from "../../src/lib/core/errors.ts";
import { encodeClaudeCwd } from "../../src/lib/core/project/encode.ts";
import { PENDING_SESSION_ID, type SessionState } from "../../src/lib/core/agent/model.ts";
import { runCli } from "../helpers/cli-process.ts";

const claudeClassify = claudeOutput().classifyLine;
const codexClassify = codexOutput().classifyLine;

/** A Claude assistant JSONL line carrying one text block. */
function claudeLine(text: string, final: boolean): string {
  return JSON.stringify({
    type: "assistant",
    message: { stop_reason: final ? "end_turn" : "tool_use", content: [{ type: "text", text }] },
  });
}

function tmpFile(name = "log.jsonl"): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), "yaco-follow-"));
  return { dir, path: join(dir, name) };
}

async function withTempHome<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const prevHome = process.env.HOME;
  const home = mkdtempSync(join(tmpdir(), "yaco-home-"));
  process.env.HOME = home;
  try {
    return await fn(home);
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  }
}

function writeClaudeTranscript(home: string, session: SessionState, lines: string[]): void {
  const dir = join(home, ".claude", "projects", encodeClaudeCwd(session.sessionPath));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${session.sessionId}.jsonl`), `${lines.join("\n")}\n`);
}

function writeCodexTranscript(home: string, sessionId: string, lines: string[]): void {
  const dir = join(home, ".codex", "sessions", "2026", "06", "23");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `rollout-2026-06-23T00-00-00-${sessionId}.jsonl`), `${lines.join("\n")}\n`);
}

/** A fake clock + sleep: each sleep advances the clock by `step` and runs an
 *  optional side effect (e.g. growing the log between polls). */
function fakeTimer(step: number, onSleep?: () => void) {
  let clock = 0;
  return {
    now: () => clock,
    sleep: async () => {
      onSleep?.();
      clock += step;
    },
  };
}

function makeState(over: Partial<SessionState>): SessionState {
  return {
    handle: "h",
    provider: "claude",
    sessionPath: "/tmp/yaco-proj",
    pid: 1,
    sessionId: "sess-1",
    status: "idle",
    createdAt: new Date(0).toISOString(),
    ...over,
  };
}

describe("turnStateFromTranscript", () => {
  it("classifies Claude normal end, tool use, prompt, and interrupt markers", async () => {
    await withTempHome(async (home) => {
      const session = makeState({ provider: "claude", sessionId: "claude-session" });

      writeClaudeTranscript(home, session, [claudeLine("done", true)]);
      expect(await turnStateFromTranscript(session)).toEqual({ status: "idle" });

      writeClaudeTranscript(home, session, [claudeLine("using a tool", false)]);
      expect(await turnStateFromTranscript(session)).toEqual({ status: "processing" });

      writeClaudeTranscript(home, session, [
        JSON.stringify({ type: "user", message: { content: "continue the task" } }),
      ]);
      expect(await turnStateFromTranscript(session)).toEqual({ status: "processing" });

      writeClaudeTranscript(home, session, [
        JSON.stringify({ type: "user", message: { content: "[Request interrupted by user]" } }),
      ]);
      expect(await turnStateFromTranscript(session)).toEqual({ status: "idle", idleReason: "interrupted" });

      writeClaudeTranscript(home, session, [
        JSON.stringify({
          type: "user",
          message: { content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] },
        }),
      ]);
      expect(await turnStateFromTranscript(session)).toEqual({ status: "idle", idleReason: "interrupted" });
    });
  });

  it("a turn that failed is over, for Claude and for Codex", async () => {
    await withTempHome(async (home) => {
      const text = "You've hit your weekly limit · resets Dec 26, 4pm";
      const claude = makeState({ provider: "claude", sessionId: "claude-session" });
      writeClaudeTranscript(home, claude, [
        JSON.stringify({ type: "user", message: { content: "continue the task" } }),
        JSON.stringify({ type: "assistant", isApiErrorMessage: true, error: "rate_limit", message: { stop_reason: "stop_sequence", content: [{ type: "text", text }] } }),
      ]);
      const codex = makeState({ provider: "codex", sessionId: "codex-session" });
      writeCodexTranscript(home, codex.sessionId, [
        JSON.stringify({ type: "event_msg", payload: { type: "task_started" } }),
        JSON.stringify({ type: "event_msg", payload: { type: "task_complete", error: { message: text, codex_error_info: "usage_limit_exceeded" } } }),
      ]);

      expect(await turnStateFromTranscript(claude)).toEqual({ status: "idle", idleReason: "limit", notice: text });
      expect(await turnStateFromTranscript(codex)).toEqual({ status: "idle", idleReason: "limit", notice: text });
    });
  });

  it("does not treat Claude tool_result text as an interrupt marker", async () => {
    await withTempHome(async (home) => {
      const session = makeState({ provider: "claude", sessionId: "claude-session" });
      writeClaudeTranscript(home, session, [
        JSON.stringify({
          type: "user",
          message: { content: [{ type: "tool_result", content: "[Request interrupted by user]" }] },
        }),
      ]);

      expect(await turnStateFromTranscript(session)).toEqual({ status: "processing" });
    });
  });

  it("skips Claude sidechain/meta entries when finding the latest turn state", async () => {
    await withTempHome(async (home) => {
      const session = makeState({ provider: "claude", sessionId: "claude-session" });
      writeClaudeTranscript(home, session, [
        claudeLine("done", true),
        JSON.stringify({ type: "user", isSidechain: true, message: { content: "[Request interrupted by user]" } }),
        JSON.stringify({ type: "user", isMeta: true, message: { content: "[Request interrupted by user]" } }),
      ]);

      expect(await turnStateFromTranscript(session)).toEqual({ status: "idle" });
    });
  });

  it("classifies Codex task events", async () => {
    await withTempHome(async (home) => {
      const session = makeState({ provider: "codex", sessionId: "codex-session" });

      writeCodexTranscript(home, session.sessionId, [
        JSON.stringify({ type: "event_msg", payload: { type: "task_complete" } }),
      ]);
      expect(await turnStateFromTranscript(session)).toEqual({ status: "idle" });

      writeCodexTranscript(home, session.sessionId, [
        JSON.stringify({ type: "event_msg", payload: { type: "task_started" } }),
      ]);
      expect(await turnStateFromTranscript(session)).toEqual({ status: "processing" });

      writeCodexTranscript(home, session.sessionId, [
        JSON.stringify({ type: "event_msg", payload: { type: "turn_aborted", reason: "interrupted" } }),
      ]);
      expect(await turnStateFromTranscript(session)).toEqual({ status: "idle", idleReason: "interrupted" });

      writeCodexTranscript(home, session.sessionId, [
        JSON.stringify({ type: "event_msg", payload: { type: "turn_aborted", reason: "error" } }),
      ]);
      expect(await turnStateFromTranscript(session)).toEqual({ status: "idle" });
    });
  });

  it("returns null for unresolved or missing transcript files", async () => {
    await withTempHome(async () => {
      expect(await turnStateFromTranscript(makeState({ sessionId: PENDING_SESSION_ID }))).toBeNull();
      expect(await turnStateFromTranscript(makeState({ provider: "claude", sessionId: "missing" }))).toBeNull();
      expect(await turnStateFromTranscript(makeState({ provider: "codex", sessionId: "missing" }))).toBeNull();
    });
  });
});

describe("followOutput", () => {
  it("emits monotonic nextOffset event frames and ends on final", async () => {
    const { dir, path } = tmpFile();
    const l1 = claudeLine("thinking…", false);
    const l2 = claudeLine("done", true);
    writeFileSync(path, `${l1}\n${l2}\n`);

    const frames: FollowFrame[] = [];
    const timer = fakeTimer(1000);
    await followOutput({
      sourcePath: path,
      startOffset: 0,
      classify: claudeClassify,
      emit: (f) => frames.push(f),
      pollMs: 1,
      maxLifetimeMs: 5000,
      ...timer,
    });
    rmSync(dir, { recursive: true, force: true });

    expect(frames).toEqual([
      { type: "event", event: { kind: "interim", text: "thinking…" }, nextOffset: Buffer.byteLength(`${l1}\n`) },
      { type: "event", event: { kind: "final", text: "done" }, nextOffset: Buffer.byteLength(`${l1}\n${l2}\n`) },
      { type: "end", reason: "final", nextOffset: Buffer.byteLength(`${l1}\n${l2}\n`) },
    ]);
    // nextOffset is strictly increasing across the event frames.
    expect(frames[0]!.nextOffset).toBeLessThan(frames[1]!.nextOffset);
  });

  it("resumes from a prior nextOffset without replaying earlier lines", async () => {
    const { dir, path } = tmpFile();
    const l1 = claudeLine("thinking…", false);
    const l2 = claudeLine("done", true);
    writeFileSync(path, `${l1}\n${l2}\n`);

    const frames: FollowFrame[] = [];
    await followOutput({
      sourcePath: path,
      startOffset: Buffer.byteLength(`${l1}\n`),
      classify: claudeClassify,
      emit: (f) => frames.push(f),
      pollMs: 1,
      maxLifetimeMs: 5000,
      ...fakeTimer(1000),
    });
    rmSync(dir, { recursive: true, force: true });

    expect(frames.map((f) => (f.type === "event" ? f.event.kind : `end:${f.reason}`))).toEqual([
      "final",
      "end:final",
    ]);
  });

  it("buffers a partial line across reads, then finalizes when completed", async () => {
    const { dir, path } = tmpFile();
    const finalLine = claudeLine("hello world", true);
    const head = finalLine.slice(0, 18); // mid-line, no newline yet
    const tail = `${finalLine.slice(18)}\n`;
    writeFileSync(path, head);

    const frames: FollowFrame[] = [];
    let appended = false;
    const timer = fakeTimer(100, () => {
      if (!appended) {
        appended = true;
        appendFileSync(path, tail);
      }
    });
    await followOutput({
      sourcePath: path,
      startOffset: 0,
      classify: claudeClassify,
      emit: (f) => frames.push(f),
      pollMs: 1,
      maxLifetimeMs: 1000,
      ...timer,
    });
    rmSync(dir, { recursive: true, force: true });

    expect(frames).toEqual([
      { type: "event", event: { kind: "final", text: "hello world" }, nextOffset: Buffer.byteLength(`${finalLine}\n`) },
      { type: "end", reason: "final", nextOffset: Buffer.byteLength(`${finalLine}\n`) },
    ]);
  });

  it("caps lifetime with a max-lifetime end frame and never a timeout event", async () => {
    const { dir, path } = tmpFile();
    const interim = claudeLine("still working", false);
    writeFileSync(path, `${interim}\n`);

    const frames: FollowFrame[] = [];
    await followOutput({
      sourcePath: path,
      startOffset: 0,
      classify: claudeClassify,
      emit: (f) => frames.push(f),
      pollMs: 1,
      maxLifetimeMs: 1000,
      ...fakeTimer(600), // two quiet polls cross the 1000ms cap
    });
    rmSync(dir, { recursive: true, force: true });

    expect(frames[0]).toEqual({
      type: "event",
      event: { kind: "interim", text: "still working" },
      nextOffset: Buffer.byteLength(`${interim}\n`),
    });
    const last = frames.at(-1)!;
    expect(last).toEqual({ type: "end", reason: "max-lifetime", nextOffset: Buffer.byteLength(`${interim}\n`) });
    // The cap is stream control, never a provider classification event.
    expect(frames.some((f) => f.type === "event" && (f.event as { kind: string }).kind === "timeout")).toBe(false);
  });

  it("ends with reason error when the source cannot be read", async () => {
    const frames: FollowFrame[] = [];
    await followOutput({
      sourcePath: join(tmpdir(), "yaco-no-such-log-xyz.jsonl"),
      startOffset: 0,
      classify: claudeClassify,
      emit: (f) => frames.push(f),
      pollMs: 1,
      maxLifetimeMs: 1000,
      ...fakeTimer(100),
    });
    expect(frames).toEqual([{ type: "end", reason: "error", nextOffset: 0 }]);
  });

  it("stops promptly on caller abort", async () => {
    const { dir, path } = tmpFile();
    writeFileSync(path, `${claudeLine("working", false)}\n`);
    const signal = { aborted: true };
    const frames: FollowFrame[] = [];
    await followOutput({
      sourcePath: path,
      startOffset: 0,
      classify: claudeClassify,
      emit: (f) => frames.push(f),
      signal,
      ...fakeTimer(100),
    });
    rmSync(dir, { recursive: true, force: true });
    expect(frames).toEqual([{ type: "end", reason: "max-lifetime", nextOffset: 0 }]);
  });

  it("emits exactly one event frame for a line carrying both text and a question", async () => {
    const { dir, path } = tmpFile();
    const line = JSON.stringify({
      type: "assistant",
      message: {
        stop_reason: "tool_use",
        content: [
          { type: "text", text: "Heads up" },
          {
            type: "tool_use",
            name: "AskUserQuestion",
            input: { questions: [{ question: "Proceed?", options: [{ label: "Yes" }] }] },
          },
        ],
      },
    });
    writeFileSync(path, `${line}\n`);

    const frames: FollowFrame[] = [];
    await followOutput({
      sourcePath: path,
      startOffset: 0,
      classify: claudeClassify,
      emit: (f) => frames.push(f),
      pollMs: 1,
      maxLifetimeMs: 1000,
      ...fakeTimer(600),
    });
    rmSync(dir, { recursive: true, force: true });

    const eventFrames = frames.filter((f) => f.type === "event");
    expect(eventFrames).toHaveLength(1);
    expect(eventFrames[0]).toEqual({
      type: "event",
      event: { kind: "question", text: expect.stringContaining("Proceed?") },
      nextOffset: Buffer.byteLength(`${line}\n`),
    });
    // No final in this line — the stream ends on the lifetime cap, not a dropped event.
    expect(frames.at(-1)).toEqual({ type: "end", reason: "max-lifetime", nextOffset: Buffer.byteLength(`${line}\n`) });
  });
});

describe("parseByteOffset", () => {
  it("accepts non-negative integers", () => {
    expect(parseByteOffset("0")).toBe(0);
    expect(parseByteOffset("207")).toBe(207);
  });

  it("rejects missing, non-numeric, negative, and fractional values", () => {
    for (const bad of [undefined, "", "abc", "12abc", "-5", "1.5", " ", "0x10"]) {
      expect(() => parseByteOffset(bad as string | undefined)).toThrow();
    }
  });
});

describe("parseOutputFollowArgs", () => {
  it("accepts the handle plus allowlisted flags (split and equal form)", () => {
    expect(parseOutputFollowArgs(["h"])).toEqual({ handle: "h", cursor: undefined, offset: undefined });
    expect(parseOutputFollowArgs(["h", "--json"])).toEqual({ handle: "h", cursor: undefined, offset: undefined });
    expect(parseOutputFollowArgs(["h", "--offset", "5", "--cursor", "oc1_x", "--json"])).toEqual({
      handle: "h",
      cursor: "oc1_x",
      offset: 5,
    });
    expect(parseOutputFollowArgs(["h", "--offset=5", "--cursor=oc1_x"])).toEqual({
      handle: "h",
      cursor: "oc1_x",
      offset: 5,
    });
  });

  it("rejects generic agent flags and unknown flags", () => {
    for (const flag of ["--all", "--wait", "--stdin", "--path", "--name", "--lines", "--strip-ansi", "-n", "--bogus"]) {
      expect(() => parseOutputFollowArgs(["h", flag])).toThrow();
    }
  });

  it("rejects malformed --cursor values (missing, empty, flag-like)", () => {
    expect(() => parseOutputFollowArgs(["h", "--cursor"])).toThrow(); // missing value
    expect(() => parseOutputFollowArgs(["h", "--cursor", ""])).toThrow(); // empty split
    expect(() => parseOutputFollowArgs(["h", "--cursor="])).toThrow(); // empty equal
    expect(() => parseOutputFollowArgs(["h", "--cursor", "--all"])).toThrow(); // flag-like value
    expect(() => parseOutputFollowArgs(["h", "--cursor", "--help"])).toThrow(); // --help as value
    expect(() => parseOutputFollowArgs(["h", "--cursor", "-h"])).toThrow(); // -h as value
    // A well-formed-looking token is accepted by the parser (binding is checked later).
    expect(parseOutputFollowArgs(["h", "--cursor", "oc1_x"]).cursor).toBe("oc1_x");
  });

  it("rejects a missing handle, extra positionals, and bad offsets", () => {
    expect(() => parseOutputFollowArgs(["--json"])).toThrow(); // no handle
    expect(() => parseOutputFollowArgs(["h", "extra"])).toThrow(); // second positional
    expect(() => parseOutputFollowArgs(["h", "--offset", "abc"])).toThrow();
    expect(() => parseOutputFollowArgs(["h", "--offset=-5"])).toThrow();
    expect(() => parseOutputFollowArgs(["h", "--offset"])).toThrow(); // missing value
  });
});

describe("provider classifyLine", () => {
  it("claude: end_turn text is final, other text is interim", () => {
    expect(claudeClassify(claudeLine("answer", true))).toEqual({ kind: "final", text: "answer" });
    expect(claudeClassify(claudeLine("step", false))).toEqual({ kind: "interim", text: "step" });
  });

  it("claude: AskUserQuestion yields a single question event folding preceding text", () => {
    const line = JSON.stringify({
      type: "assistant",
      message: {
        stop_reason: "tool_use",
        content: [
          { type: "text", text: "Let me confirm" },
          {
            type: "tool_use",
            name: "AskUserQuestion",
            input: { questions: [{ question: "Pick one", options: [{ label: "A" }, { label: "B" }] }] },
          },
        ],
      },
    });
    // One event per line keeps nextOffset unambiguous across reconnects.
    const event = claudeClassify(line);
    expect(event?.kind).toBe("question");
    expect(event?.text).toContain("Let me confirm");
    expect(event?.text).toContain("Pick one");
  });

  it("claude: junk and non-assistant lines yield null", () => {
    expect(claudeClassify("{not json")).toBeNull();
    expect(claudeClassify(JSON.stringify({ type: "user" }))).toBeNull();
  });

  it("codex: agent_message phases map to final/interim, else null", () => {
    const msg = (phase: string) =>
      JSON.stringify({ type: "event_msg", payload: { type: "agent_message", phase, message: "hi" } });
    expect(codexClassify(msg("final_answer"))).toEqual({ kind: "final", text: "hi" });
    expect(codexClassify(msg("commentary"))).toEqual({ kind: "interim", text: "hi" });
    expect(codexClassify(msg("other"))).toBeNull();
    expect(codexClassify(JSON.stringify({ type: "response_item" }))).toBeNull();
  });

  // The rollout event stream also carries an agent message as an
  // `item_completed` envelope wrapping an `AgentMessage` item — the phase and
  // the text are the same two facts, one level deeper. A turn whose final lands
  // in this shape and is not recognised never produces a `final` event, so
  // `agent wait` runs to its lifetime cap and the idle notice stays empty.
  it("codex: an item_completed AgentMessage maps by the same phases", () => {
    const item = (phase: string, ...texts: string[]) =>
      JSON.stringify({
        type: "event_msg",
        payload: {
          type: "item_completed",
          thread_id: "019ff247-76e5-7e23-ad01-4bf401ebf427",
          item: { type: "AgentMessage", id: "msg_1", phase, content: texts.map((text) => ({ type: "Text", text })) },
        },
      });
    expect(codexClassify(item("final_answer", "done"))).toEqual({ kind: "final", text: "done" });
    expect(codexClassify(item("commentary", "thinking out loud"))).toEqual({
      kind: "interim",
      text: "thinking out loud",
    });
    expect(codexClassify(item("final_answer", "one", "two"))).toEqual({ kind: "final", text: "one\ntwo" });
    expect(codexClassify(item("other", "x"))).toBeNull();
    expect(codexClassify(item("final_answer", "   "))).toBeNull();
  });

  it("codex: only `Text` content blocks contribute to an agent message", () => {
    const line = JSON.stringify({
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: {
          type: "AgentMessage",
          id: "msg_1",
          phase: "final_answer",
          content: [
            { type: "Metadata", text: "internal" },
            { type: "Text", text: "answer" },
          ],
        },
      },
    });
    expect(codexClassify(line)).toEqual({ kind: "final", text: "answer" });
  });

  it("codex: a non-message item_completed is not an agent message", () => {
    const line = JSON.stringify({
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: { type: "CommandExecution", id: "exec-1", command: ["/bin/bash", "-lc", "ls"], exit_code: 0 },
      },
    });
    expect(codexClassify(line)).toBeNull();
  });
});

describe("cursor token", () => {
  it("round-trips an opaque, session-bound token", () => {
    const token = encodeCursorToken({ provider: "claude", sessionId: "s1", path: "/home/me/.claude/x.jsonl" });
    expect(token).not.toContain("/home/me");
    expect(decodeCursorToken(token)).toEqual({ provider: "claude", sessionId: "s1", path: "/home/me/.claude/x.jsonl" });
  });

  it("rejects non-tokens (raw paths, garbage)", () => {
    expect(decodeCursorToken("/etc/passwd")).toBeNull();
    expect(decodeCursorToken("oc1_not-base64-$$$")).toBeNull();
    expect(decodeCursorToken("")).toBeNull();
  });
});

describe("claude resolveCursor", () => {
  it("returns an opaque token, byte offset, and mtime for a resolved session", async () => {
    const home = mkdtempSync(join(tmpdir(), "yaco-home-"));
    const sessionPath = "/tmp/yaco-cursor-proj";
    const sessionId = "sess-cursor";
    const dir = join(home, ".claude", "projects", encodeClaudeCwd(sessionPath));
    mkdirSync(dir, { recursive: true });
    const logPath = join(dir, `${sessionId}.jsonl`);
    writeFileSync(logPath, "line one\n");

    const prevHome = process.env["HOME"];
    process.env["HOME"] = home;
    try {
      const cursor = await claudeOutput().resolveCursor(makeState({ sessionPath, sessionId }));
      expect(cursor).not.toBeNull();
      expect(cursor!.offset).toBe(Buffer.byteLength("line one\n"));
      expect(cursor!.sourceMtimeMs).toBeGreaterThan(0);
      // Token is opaque (not the raw path) but decodes to the bound session+path.
      expect(cursor!.token).not.toBe(logPath);
      expect(decodeCursorToken(cursor!.token)).toEqual({ provider: "claude", sessionId, path: logPath });
    } finally {
      if (prevHome === undefined) delete process.env["HOME"];
      else process.env["HOME"] = prevHome;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("returns null for a pending sessionId", async () => {
    const cursor = await claudeOutput().resolveCursor(makeState({ sessionId: PENDING_SESSION_ID }));
    expect(cursor).toBeNull();
  });
});

function runJson(
  args: string[],
  extraEnv: Record<string, string> = {},
): { status: number | null; data: unknown; stdout: string } {
  const r = runCli(args, { env: { ...process.env, NO_COLOR: "1", ...extraEnv } });
  let data: unknown;
  try {
    data = JSON.parse((r.stdout ?? "").trim());
  } catch {
    data = undefined;
  }
  return { status: r.status, data, stdout: r.stdout ?? "" };
}

describe("agent output help envelopes", () => {
  for (const sub of ["output-cursor", "output-follow"]) {
    it(`\`agent ${sub} --help --json\` returns a success envelope`, () => {
      const { status, data } = runJson(["agent", sub, "--help", "--json"]);
      expect(status).toBe(0);
      expect(data).toMatchObject({ ok: true, data: { help: expect.any(String) } });
    });
  }

  // Standalone help only — `--help`/`-h` alone (the global `--json` aside) is a
  // help request; a `--help`/`-h` that is a flag VALUE is not (covered by the
  // cursor-validation suite as USAGE).
  for (const args of [["output-follow", "-h", "--json"], ["output-follow", "--help"]]) {
    it(`\`agent ${args.join(" ")}\` returns help, not a stream`, () => {
      const { status, data, stdout } = runJson(["agent", ...args]);
      expect(status).toBe(0);
      // --json → envelope; bare --help → raw help text. Either way, help text only.
      if (args.includes("--json")) {
        expect(data).toMatchObject({ ok: true, data: { help: expect.any(String) } });
      } else {
        expect(stdout).toContain("output-follow");
      }
    });
  }
});

/** Build a hermetic sandbox with one live claude session whose log already
 *  contains an interim + final turn. Returns the env + a follow runner. */
function setupFollowSandbox() {
  const sandbox = mkdtempSync(join(tmpdir(), "yaco-follow-e2e-"));
  const home = join(sandbox, "home");
  const sessionsDir = join(sandbox, "sessions");
  mkdirSync(sessionsDir, { recursive: true });

  const handle = "follow-e2e";
  const sessionId = "sess-e2e";
  const sessionPath = "/tmp/yaco-e2e-proj";
  writeFileSync(
    join(sessionsDir, `${handle}.json`),
    JSON.stringify(makeState({ handle, sessionId, sessionPath, pid: 999_999 })),
  );

  const projDir = join(home, ".claude", "projects", encodeClaudeCwd(sessionPath));
  mkdirSync(projDir, { recursive: true });
  writeFileSync(
    join(projDir, `${sessionId}.jsonl`),
    `${claudeLine("working", false)}\n${claudeLine("all done", true)}\n`,
  );

  const env = { ...process.env, NO_COLOR: "1", HOME: home, YACO_AGENT_SESSIONS_DIR: sessionsDir };
  const runFollow = (extraArgs: string[]) =>
    runCli(["agent", "output-follow", handle, ...extraArgs], { env });

  return { sandbox, handle, sessionId, sessionPath, runFollow };
}

describe("agent output-follow stream (e2e)", () => {
  it("streams raw NDJSON event frames with nextOffset and ends on final", () => {
    const { sandbox, runFollow } = setupFollowSandbox();
    const r = runFollow(["--offset", "0", "--json"]);
    rmSync(sandbox, { recursive: true, force: true });

    expect(r.status).toBe(0);
    const frames = (r.stdout ?? "")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as FollowFrame);

    expect(frames.map((f) => (f.type === "event" ? f.event.kind : `end:${f.reason}`))).toEqual([
      "interim",
      "final",
      "end:final",
    ]);
    for (const f of frames) expect(typeof f.nextOffset).toBe("number");
    expect(frames.some((f) => f.type === "event" && (f.event as { kind: string }).kind === "timeout")).toBe(false);
    expect(frames[0]!.nextOffset).toBeLessThan(frames[1]!.nextOffset);
  });
});

describe("agent output-follow cursor validation (security)", () => {
  it("rejects an arbitrary readable path as --cursor without streaming it", () => {
    const { sandbox, runFollow } = setupFollowSandbox();
    const r = runFollow(["--cursor", "/etc/hostname", "--offset", "0", "--json"]);
    rmSync(sandbox, { recursive: true, force: true });

    expect(r.status).not.toBe(0);
    // No NDJSON frames on stdout; the failure rides the error envelope on stderr.
    expect((r.stdout ?? "").trim()).toBe("");
    const err = JSON.parse((r.stderr ?? "").trim());
    expect(err.ok).toBe(false);
    expect(err.error.code).toBe("INVALID");
  });

  it("rejects an equal-form --cursor=<raw path> without streaming it", () => {
    const { sandbox, runFollow } = setupFollowSandbox();
    const r = runFollow(["--cursor=/etc/hostname", "--offset=0", "--json"]);
    rmSync(sandbox, { recursive: true, force: true });

    expect(r.status).not.toBe(0);
    expect((r.stdout ?? "").trim()).toBe("");
    expect(JSON.parse((r.stderr ?? "").trim()).error.code).toBe("INVALID");
  });

  // Malformed --cursor invocations must fail as USAGE before state resolution
  // or any stream frame (distinct from a well-formed-but-wrong token → INVALID).
  const malformedCursorCases: Array<[string, string[]]> = [
    ["missing value", ["--json", "--cursor"]],
    ["empty split value", ["--cursor", "", "--json"]],
    ["empty equal value", ["--cursor=", "--json"]],
    ["flag-like value --all", ["--cursor", "--all", "--json"]],
    ["flag-like value --help", ["--cursor", "--help", "--json"]],
    ["flag-like value -h", ["--cursor", "-h", "--json"]],
  ];
  for (const [desc, args] of malformedCursorCases) {
    it(`rejects --cursor with ${desc} as USAGE before streaming`, () => {
      const { sandbox, runFollow } = setupFollowSandbox();
      const r = runFollow(args);
      rmSync(sandbox, { recursive: true, force: true });

      expect(r.status).not.toBe(0);
      expect((r.stdout ?? "").trim()).toBe("");
      expect(JSON.parse((r.stderr ?? "").trim()).error.code).toBe("USAGE");
    });
  }

  it("rejects a well-formed token minted for a different session", () => {
    const { sandbox, runFollow } = setupFollowSandbox();
    const foreign = encodeCursorToken({
      provider: "claude",
      sessionId: "some-other-session",
      path: join("/tmp", "elsewhere.jsonl"),
    });
    const r = runFollow(["--cursor", foreign, "--offset", "0", "--json"]);
    rmSync(sandbox, { recursive: true, force: true });

    expect(r.status).not.toBe(0);
    expect((r.stdout ?? "").trim()).toBe("");
    const err = JSON.parse((r.stderr ?? "").trim());
    expect(err.error.code).toBe("INVALID");
  });

  it("rejects a token of the log that the session has left, and accepts the current one", () => {
    const { sandbox, sessionId, sessionPath, runFollow } = setupFollowSandbox();
    const dir = join(sandbox, "home", ".claude", "projects", encodeClaudeCwd(sessionPath));
    const token = (name: string) =>
      encodeCursorToken({ provider: "claude", sessionId, path: join(dir, name) });
    const left = runFollow(["--cursor", token("before-the-rewind.jsonl"), "--offset", "9000", "--json"]);
    const current = runFollow(["--cursor", token(`${sessionId}.jsonl`), "--offset", "0", "--json"]);
    rmSync(sandbox, { recursive: true, force: true });

    expect((left.stdout ?? "").trim()).toBe("");
    expect(JSON.parse((left.stderr ?? "").trim()).error.code).toBe("CONFLICT");
    expect(current.status).toBe(0);
    expect(current.stdout).toContain("all done");
  });

  // A path-traversal handle must be rejected before `readState` opens any file,
  // so it can never aim the state read at a `.json` outside the sessions dir.
  // Every other session-targeted command (status/rename/kill) validates first.
  it("rejects a traversal handle without reading an out-of-tree state file", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "yaco-follow-traversal-"));
    const sessionsDir = join(sandbox, "sessions");
    mkdirSync(join(sandbox, "secret"), { recursive: true });
    mkdirSync(sessionsDir, { recursive: true });
    // A valid-looking state file OUTSIDE the sessions dir that a `../` handle
    // would otherwise reach.
    writeFileSync(
      join(sandbox, "secret", "leak.json"),
      JSON.stringify(makeState({ handle: "leak" })),
    );
    const env = { ...process.env, NO_COLOR: "1", YACO_AGENT_SESSIONS_DIR: sessionsDir };
    for (const args of [["output-cursor", "../secret/leak"], ["output-follow", "../secret/leak", "--offset", "0"]]) {
      const r = runCli(
        ["agent", ...args, "--json"],
        { env },
      );
      expect(r.status).not.toBe(0);
      expect((r.stdout ?? "").trim()).toBe(""); // no cursor / no NDJSON frames
      const err = JSON.parse((r.stderr ?? "").trim());
      expect(err.ok).toBe(false);
      expect(err.error.message).toContain("Invalid session name");
    }
    rmSync(sandbox, { recursive: true, force: true });
  });
});

describe("agent output-follow offset validation", () => {
  for (const bad of ["abc", "-5", "1.5", "0x10"]) {
    // Both split form (`--offset X`) and equal form (`--offset=X`) must validate.
    for (const args of [["--offset", bad, "--json"], [`--offset=${bad}`, "--json"]]) {
      it(`rejects ${args.join(" ")} before any frame is written`, () => {
        const { sandbox, runFollow } = setupFollowSandbox();
        const r = runFollow(args);
        rmSync(sandbox, { recursive: true, force: true });

        expect(r.status).not.toBe(0);
        expect((r.stdout ?? "").trim()).toBe("");
        const err = JSON.parse((r.stderr ?? "").trim());
        expect(err.ok).toBe(false);
        expect(err.error.code).toBe("USAGE");
      });
    }
  }

  it("accepts a valid equal-form --offset=0 and streams frames", () => {
    const { sandbox, runFollow } = setupFollowSandbox();
    const r = runFollow(["--offset=0", "--json"]);
    rmSync(sandbox, { recursive: true, force: true });

    expect(r.status).toBe(0);
    const frames = (r.stdout ?? "")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as FollowFrame);
    expect(frames.map((f) => (f.type === "event" ? f.event.kind : `end:${f.reason}`))).toEqual([
      "interim",
      "final",
      "end:final",
    ]);
  });

  it("rejects --offset with a missing value", () => {
    const { sandbox, runFollow } = setupFollowSandbox();
    // `--json` is placed first so `--offset` lands at the end with no value.
    const r = runFollow(["--json", "--offset"]);
    rmSync(sandbox, { recursive: true, force: true });

    expect(r.status).not.toBe(0);
    expect((r.stdout ?? "").trim()).toBe("");
    const err = JSON.parse((r.stderr ?? "").trim());
    expect(err.error.code).toBe("USAGE");
  });

  it("rejects an empty equal-form --offset=", () => {
    const { sandbox, runFollow } = setupFollowSandbox();
    const r = runFollow(["--offset=", "--json"]);
    rmSync(sandbox, { recursive: true, force: true });

    expect(r.status).not.toBe(0);
    expect((r.stdout ?? "").trim()).toBe("");
    expect(JSON.parse((r.stderr ?? "").trim()).error.code).toBe("USAGE");
  });

  // Generic agent flags that the shared parser would otherwise absorb must be
  // rejected by output-follow's strict allowlist, before any frame is written.
  for (const flag of ["--bogus", "--all", "--wait", "--stdin", "--path", "--name", "--lines", "--strip-ansi"]) {
    it(`rejects generic/unknown flag ${flag} before streaming`, () => {
      const { sandbox, runFollow } = setupFollowSandbox();
      const r = runFollow([flag, "--json"]);
      rmSync(sandbox, { recursive: true, force: true });

      expect(r.status).not.toBe(0);
      expect((r.stdout ?? "").trim()).toBe("");
      expect(JSON.parse((r.stderr ?? "").trim()).error.code).toBe("USAGE");
    });
  }
});

// -- Completion wait helper --

function codexLine(message: string, phase: string): string {
  return JSON.stringify({ type: "event_msg", payload: { type: "agent_message", phase, message } });
}

/** Build a hermetic sandbox: one session state file plus (optionally) its
 *  provider log, with HOME + sessions dir pointed at the sandbox. Returns the
 *  handle and a cleanup that restores env and removes the sandbox. */
function waitSandbox(opts: {
  provider?: "claude" | "codex";
  sessionId?: string;
  logLines?: string[];
  trailingNewline?: boolean;
}): { handle: string; logPath: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "yaco-wait-"));
  const home = join(root, "home");
  const sessionsDir = join(root, "sessions");
  mkdirSync(sessionsDir, { recursive: true });

  const provider = opts.provider ?? "claude";
  const handle = "wait-h";
  const sessionId = opts.sessionId ?? "sess-wait";
  const sessionPath = "/tmp/yaco-wait-proj";
  writeFileSync(
    join(sessionsDir, `${handle}.json`),
    JSON.stringify(makeState({ handle, provider, sessionId, sessionPath, pid: 999_999 })),
  );

  let logPath = "";
  if (opts.logLines) {
    if (provider === "claude") {
      const dir = join(home, ".claude", "projects", encodeClaudeCwd(sessionPath));
      mkdirSync(dir, { recursive: true });
      logPath = join(dir, `${sessionId}.jsonl`);
    } else {
      const dir = join(home, ".codex", "sessions", "2026", "01", "01");
      mkdirSync(dir, { recursive: true });
      logPath = join(dir, `rollout-${sessionId}.jsonl`);
    }
    writeFileSync(
      logPath,
      opts.logLines.join("\n") + (opts.trailingNewline === false ? "" : "\n"),
    );
  }

  const prevHome = process.env["HOME"];
  const prevSessions = process.env["YACO_AGENT_SESSIONS_DIR"];
  process.env["HOME"] = home;
  process.env["YACO_AGENT_SESSIONS_DIR"] = sessionsDir;
  const cleanup = () => {
    if (prevHome === undefined) delete process.env["HOME"];
    else process.env["HOME"] = prevHome;
    if (prevSessions === undefined) delete process.env["YACO_AGENT_SESSIONS_DIR"];
    else process.env["YACO_AGENT_SESSIONS_DIR"] = prevSessions;
    rmSync(root, { recursive: true, force: true });
  };
  return { handle, logPath, cleanup };
}

/** Run the wait helper with an injected fast clock and liveness, capturing a
 *  thrown CliError's code for assertions. */
async function runWait(
  handle: string,
  origin: Parameters<typeof waitForAgentCompletion>[1],
  over: { isAlive?: boolean; timeoutMs?: number; step?: number } = {},
) {
  return waitForAgentCompletion(handle, origin, {
    isAlive: () => over.isAlive ?? true,
    timeoutMs: over.timeoutMs ?? 100_000,
    pollMs: 1,
    ...fakeTimer(over.step ?? 10),
  });
}

async function expectWaitError(
  handle: string,
  origin: Parameters<typeof waitForAgentCompletion>[1],
  over: { isAlive?: boolean; timeoutMs?: number; step?: number } = {},
): Promise<CliError> {
  try {
    await runWait(handle, origin, over);
  } catch (e) {
    return e as CliError;
  }
  throw new Error("expected waitForAgentCompletion to reject");
}

const apiError = (over: object = {}): string => JSON.stringify({
  type: "assistant", isApiErrorMessage: true, error: "rate_limit",
  message: { stop_reason: "stop_sequence", content: [{ type: "text", text: "You've hit your weekly limit" }] }, ...over,
});
const userLine = JSON.stringify({ type: "user", message: { content: "go on" } });

describe("waitForAgentCompletion", () => {
  it.each([
    ["a rate limit", {}, "RATE_LIMIT"],
    ["another error", { error: "server_error" }, "IO"],
  ])("ends with the reason when the turn failed with %s", async (_, over, code) => {
    const { handle, cleanup } = waitSandbox({ logLines: [userLine, apiError(over)] });
    try {
      const error = await expectWaitError(handle, { kind: "from-start" }, { step: 500 });
      expect(error).toMatchObject({ code, message: expect.stringContaining("You've hit your weekly limit"), details: { reason: "TURN_FAILED" } });
    } finally {
      cleanup();
    }
  });

  const codexEvent = (payload: object): string => JSON.stringify({ type: "event_msg", payload });
  const started = codexEvent({ type: "task_started" });
  const codexFailed = (codex_error_info: string) =>
    codexEvent({ type: "task_complete", last_agent_message: null, error: { message: "the reason", codex_error_info } });
  const interrupted = codexEvent({ type: "turn_aborted", reason: "interrupted" });
  const silent = codexEvent({ type: "task_complete", last_agent_message: null });
  const claudeInterrupted = JSON.stringify({ type: "user", message: { content: [{ type: "text", text: "[Request interrupted by user]" }] } });

  it.each([
    ["a usage limit of Codex", "codex", codexFailed("usage_limit_exceeded"), "RATE_LIMIT", "TURN_FAILED", "the reason"],
    ["another error of Codex", "codex", codexFailed("server_overloaded"), "IO", "TURN_FAILED", "the reason"],
    ["an interrupt of Codex", "codex", interrupted, "CONFLICT", "TURN_INTERRUPTED", "--idle"],
    ["a turn of Codex without a text", "codex", silent, "CONFLICT", "TURN_SILENT", "without an answer"],
    ["an interrupt of Claude", "claude", claudeInterrupted, "CONFLICT", "TURN_INTERRUPTED", "--idle"],
  ] as const)("ends after %s", async (_, provider, end, code, reason, text) => {
    const { handle, cleanup } = waitSandbox({ provider, logLines: [started, end] });
    try {
      const error = await expectWaitError(handle, { kind: "from-start" }, { step: 500 });
      expect(error).toMatchObject({ code, message: expect.stringContaining(text), details: { reason } });
    } finally {
      cleanup();
    }
  });

  it("ends with the plan that Codex wrote", async () => {
    const { handle, cleanup } = waitSandbox({ provider: "codex", logLines: [started, silent] });
    const file = join(process.env["YACO_AGENT_SESSIONS_DIR"]!, `${handle}.json`);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf-8")), status: "blocked", blockReason: "permission", notice: "Plan: add it" }));
    try {
      const error = await expectWaitError(handle, { kind: "from-start" }, { step: 500 });
      expect(error).toMatchObject({ code: "CONFLICT", message: expect.stringContaining("waits for a permission; its user must answer. It asks: Plan: add it") });
    } finally {
      cleanup();
    }
  });

  it.each([[codexFailed("usage_limit_exceeded")], [interrupted], [silent]])("goes on when Codex starts another turn after %s", async (end) => {
    const { handle, logPath, cleanup } = waitSandbox({ provider: "codex", logLines: [started, end, started] });
    let polls = 0;
    const timer = fakeTimer(500, () => { if (++polls === 30) appendFileSync(logPath, `${codexLine("done", "final_answer")}\n`); });
    try {
      const wait = waitForAgentCompletion(handle, { kind: "from-start" }, { isAlive: () => true, timeoutMs: 100_000, pollMs: 1, ...timer });
      expect((await wait).text).toBe("done");
    } finally {
      cleanup();
    }
  });

  it("does not give the error of the run before a resume", async () => {
    const { handle, logPath, cleanup } = waitSandbox({ logLines: [apiError({ timestamp: "2025-01-01T00:00:00.000Z" })] });
    const file = join(process.env["YACO_AGENT_SESSIONS_DIR"]!, `${handle}.json`);
    const session = JSON.parse(readFileSync(file, "utf-8"));
    writeFileSync(file, JSON.stringify({ ...session, resumedFrom: session.sessionId, createdAt: "2026-01-01T00:00:00.000Z" }));
    let polls = 0;
    const timer = fakeTimer(500, () => { if (++polls === 20) appendFileSync(logPath, `${userLine}\n${claudeLine("done", true)}\n`); });
    try {
      const wait = waitForAgentCompletion(handle, { kind: "from-start" }, { isAlive: () => true, timeoutMs: 100_000, pollMs: 1, ...timer });
      expect((await wait).text).toBe("done");
    } finally {
      cleanup();
    }
  });

  it.each([
    ["a command of the TUI", { type: "user", message: { content: "<command-name>/usage</command-name>" } }],
    ["a caveat before such a command", { type: "user", isMeta: true, message: { content: "<local-command-caveat>x</local-command-caveat>" } }],
    ["a subagent", { type: "user", isSidechain: true, message: { content: "x" } }],
  ])("still tells of the failed turn after a record of %s", async (_, record) => {
    const { handle, cleanup } = waitSandbox({ logLines: [apiError(), JSON.stringify(record)] });
    try {
      expect(await expectWaitError(handle, { kind: "from-start" }, { step: 500 })).toMatchObject({ code: "RATE_LIMIT" });
    } finally {
      cleanup();
    }
  });

  it.each([
    ["goes on after a failed turn", [apiError(), userLine, claudeLine("done", true)]],
    ["does not take the error of a subagent", [apiError({ isSidechain: true }), claudeLine("done", true)]],
  ])("%s", async (_, logLines) => {
    const { handle, cleanup } = waitSandbox({ logLines });
    try {
      expect(await runWait(handle, { kind: "from-start" })).toMatchObject({ outcome: "final", text: "done" });
    } finally {
      cleanup();
    }
  });

  it("waits on when the user goes on after the failed turn", async () => {
    const { handle, logPath, cleanup } = waitSandbox({ logLines: [apiError()] });
    let polls = 0;
    try {
      const timer = fakeTimer(500, () => {
        if (++polls === 2) appendFileSync(logPath, `${userLine}\n`);
        if (polls === 20) appendFileSync(logPath, `${claudeLine("done", true)}\n`);
      });
      const result = await waitForAgentCompletion(handle, { kind: "from-start" }, { isAlive: () => true, timeoutMs: 100_000, pollMs: 1, ...timer });
      expect(result.text).toBe("done");
    } finally {
      cleanup();
    }
  });

  it("returns the Claude final answer from provider-log start", async () => {
    const { handle, cleanup } = waitSandbox({
      logLines: [claudeLine("thinking", false), claudeLine("done", true)],
    });
    try {
      const r = await runWait(handle, { kind: "from-start" });
      expect(r).toEqual({ handle, provider: "claude", outcome: "final", text: "done" });
    } finally {
      cleanup();
    }
  });

  it("returns a Claude question as outcome=question without waiting for a final", async () => {
    const questionLine = JSON.stringify({
      type: "assistant",
      message: {
        stop_reason: "tool_use",
        content: [{ type: "tool_use", name: "AskUserQuestion", input: { questions: [{ question: "Proceed?", options: [{ label: "Yes" }] }] } }],
      },
    });
    const { handle, cleanup } = waitSandbox({ logLines: [questionLine] });
    try {
      const r = await runWait(handle, { kind: "from-start" });
      expect(r.outcome).toBe("question");
      expect(r.text).toContain("Proceed?");
    } finally {
      cleanup();
    }
  });

  it("returns the Codex final_answer", async () => {
    const { handle, cleanup } = waitSandbox({
      provider: "codex",
      logLines: [codexLine("step", "commentary"), codexLine("the answer", "final_answer")],
    });
    try {
      const r = await runWait(handle, { kind: "from-start" });
      expect(r).toEqual({ handle, provider: "codex", outcome: "final", text: "the answer" });
    } finally {
      cleanup();
    }
  });

  it("raises TIMEOUT when no final arrives within the lifetime cap (session alive)", async () => {
    const { handle, cleanup } = waitSandbox({ logLines: [claudeLine("working", false)] });
    try {
      const err = await expectWaitError(handle, { kind: "from-start" }, { timeoutMs: 1000, step: 600 });
      expect(err.code).toBe("TIMEOUT");
    } finally {
      cleanup();
    }
  });

  it("raises NOT_FOUND when there is no provider log", async () => {
    const { handle, cleanup } = waitSandbox({}); // no log written
    try {
      const err = await expectWaitError(handle, { kind: "from-start" }, { isAlive: false });
      expect(err.code).toBe("NOT_FOUND");
    } finally {
      cleanup();
    }
  });

  it("raises INVALID for a malformed cursor token", async () => {
    const { handle, cleanup } = waitSandbox({ logLines: [claudeLine("done", true)] });
    try {
      const err = await expectWaitError(handle, { kind: "cursor", token: "not-a-token", offset: 0 });
      expect(err.code).toBe("INVALID");
    } finally {
      cleanup();
    }
  });

  it("raises INVALID for a well-formed cursor minted for a different session", async () => {
    const { handle, cleanup } = waitSandbox({ logLines: [claudeLine("done", true)] });
    const foreign = encodeCursorToken({ provider: "claude", sessionId: "other-session", path: "/tmp/x.jsonl" });
    try {
      const err = await expectWaitError(handle, { kind: "cursor", token: foreign, offset: 0 });
      expect(err.code).toBe("INVALID");
    } finally {
      cleanup();
    }
  });

  it("does not replay a resumed session's old final answer (stale-answer guard)", async () => {
    // The log holds an OLD final from before the resume. A wait from a cursor at
    // the log's current EOF must not return it; with no new content and the
    // session gone, it drains to ENDED_NO_FINAL.
    const { handle, cleanup } = waitSandbox({ logLines: [claudeLine("OLD answer", true)] });
    try {
      const cursor = await runOutputCursor(handle);
      const err = await expectWaitError(
        handle,
        { kind: "cursor", token: cursor.token, offset: cursor.offset },
        { isAlive: false },
      );
      expect(err.code).toBe("NOT_FOUND");
      expect((err.details as { reason?: string }).reason).toBe("ENDED_NO_FINAL");
    } finally {
      cleanup();
    }
  });

  it("recovers a final found while draining a session that ended before it was parsed", async () => {
    const { handle, cleanup } = waitSandbox({
      logLines: [claudeLine("interim", false), claudeLine("recovered", true)],
    });
    try {
      const r = await runWait(handle, { kind: "from-start" }, { isAlive: false });
      expect(r).toEqual({ handle, provider: "claude", outcome: "final", text: "recovered" });
    } finally {
      cleanup();
    }
  });

  it("recovers a dead session's final record written WITHOUT a trailing newline", async () => {
    // The session flushed its final JSON record but died before the closing
    // newline; the drain must still classify it rather than report ENDED_NO_FINAL.
    const { handle, cleanup } = waitSandbox({
      logLines: [claudeLine("interim", false), claudeLine("tail final", true)],
      trailingNewline: false,
    });
    try {
      const r = await runWait(handle, { kind: "from-start" }, { isAlive: false });
      expect(r).toEqual({ handle, provider: "claude", outcome: "final", text: "tail final" });
    } finally {
      cleanup();
    }
  });

  it("follows a session that is renamed during the wait", async () => {
    const { handle, logPath, cleanup } = waitSandbox({ logLines: [claudeLine("interim", false)] });
    try {
      let polls = 0;
      let current = handle;
      const r = await waitForAgentCompletion(handle, { kind: "from-start" }, {
        isAlive: (name) => name === current,
        timeoutMs: 100_000,
        ...fakeTimer(10),
        sleep: async () => {
          polls++;
          if (polls === 2) renameState(handle, current = "moved");
          if (polls === 20) appendFileSync(logPath, claudeLine("done", true) + "\n");
        },
      });
      expect(r).toEqual({ handle, provider: "claude", outcome: "final", text: "done" });
    } finally {
      cleanup();
    }
  });

  it("ends when a new session has the name of the one that it waits for", async () => {
    const { handle, cleanup } = waitSandbox({ logLines: [claudeLine("interim", false)] });
    try {
      let polls = 0;
      const err = await waitForAgentCompletion(handle, { kind: "from-start" }, {
        isAlive: () => true,
        timeoutMs: 1000,
        ...fakeTimer(10, () => {
          if (++polls === 2) writeState(makeState({ handle, createdAt: "2030-01-01T00:00:00.000Z" }));
        }),
      }).catch((e: CliError) => e);
      expect(err).toMatchObject({ code: "NOT_FOUND", details: { reason: "ENDED_NO_FINAL" } });
    } finally {
      cleanup();
    }
  });

  it("raises NOT_FOUND(reason=ENDED_NO_FINAL) when a dead session has no final", async () => {
    const { handle, cleanup } = waitSandbox({ logLines: [claudeLine("interim only", false)] });
    try {
      const err = await expectWaitError(handle, { kind: "from-start" }, { isAlive: false });
      expect(err.code).toBe("NOT_FOUND");
      expect((err.details as { reason?: string }).reason).toBe("ENDED_NO_FINAL");
    } finally {
      cleanup();
    }
  });

  it("raises INVALID for an unsupported provider", async () => {
    const { handle, cleanup } = waitSandbox({ logLines: [claudeLine("done", true)] });
    // Rewrite the state file to an unknown provider id.
    const sessionsDir = process.env["YACO_AGENT_SESSIONS_DIR"]!;
    writeFileSync(
      join(sessionsDir, `${handle}.json`),
      JSON.stringify(makeState({ handle, provider: "unknown", sessionId: "sess-wait" })),
    );
    try {
      const err = await expectWaitError(handle, { kind: "from-start" });
      expect(err.code).toBe("INVALID");
    } finally {
      cleanup();
    }
  });
});

describe("wait --from-start on a session that went on", () => {
  const userLine = (content: unknown) => JSON.stringify({ type: "user", message: { content } });
  const questionLine = JSON.stringify({
    type: "assistant",
    message: { stop_reason: "tool_use", content: [{ type: "tool_use", id: "q", name: "AskUserQuestion", input: { questions: [{ question: "Proceed?" }] } }] },
  });
  const codexUser = JSON.stringify({ type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "Text", text: "more" }] } } });

  async function waitOnce(provider: "claude" | "codex", logLines: string[], onSleep?: (logPath: string) => void) {
    const { handle, logPath, cleanup } = waitSandbox({ provider, logLines });
    try {
      return await waitForAgentCompletion(handle, { kind: "from-start" }, {
        refuseOld: true, isAlive: () => true, timeoutMs: 1000, ...fakeTimer(10, () => onSleep?.(logPath)),
      }).catch((e: CliError) => e);
    } finally {
      cleanup();
    }
  }

  it.each([
    ["a second prompt", "claude", [userLine("go"), claudeLine("one", true), userLine("more")]],
    ["a second answer", "claude", [userLine("go"), claudeLine("one", true), userLine("more"), claudeLine("two", true)]],
    ["a turn that a task started", "claude", [userLine("go"), claudeLine("one", true), userLine("<task-notification><summary>done</summary></task-notification>"), claudeLine("two", true)]],
    ["an answered question", "claude", [userLine("go"), questionLine, userLine([{ type: "tool_result", tool_use_id: "q", content: "Yes" }])]],
    ["a second prompt with a line separator in it", "claude", [userLine("go"), claudeLine("one", true), userLine("more\u2028text")]],
    ["a second prompt of codex", "codex", [codexLine("one", "final_answer"), codexUser]],
  ] as const)("refuses after %s, and names the command to use", async (_name, provider, lines) => {
    expect(await waitOnce(provider, [...lines])).toMatchObject({ code: "CONFLICT", message: expect.stringContaining("yaco agent wait wait-h --idle") });
  });

  it.each([
    ["one turn", [userLine("go"), claudeLine("one", true)]],
    ["a command of the TUI after it", [userLine("go"), claudeLine("one", true), userLine("<command-name>/rename</command-name>")]],
    ["a message during the first turn", [userLine("go"), claudeLine("step", false), userLine("also this"), claudeLine("one", true)]],
  ])("gives the answer after %s", async (_name, lines) => {
    expect(await waitOnce("claude", lines)).toMatchObject({ outcome: "final", text: "one" });
  });

  it("gives an answer that came during the wait, also when the next turn began at once", async () => {
    let written = false;
    const result = await waitOnce("claude", [userLine("go")], (logPath) => {
      if (!written) appendFileSync(logPath, [claudeLine("one", true), userLine("more"), ""].join("\n"));
      written = true;
    });
    expect(result).toMatchObject({ outcome: "final", text: "one" });
  });

  it("gives an answer that came during the wait in a resumed session", async () => {
    const { handle, logPath, cleanup } = waitSandbox({ logLines: [userLine("go")] });
    try {
      writeState({ ...readState(handle)!, resumedFrom: "sess-wait" });
      const result = await waitForAgentCompletion(handle, { kind: "from-start" }, {
        refuseOld: true, isAlive: () => true, timeoutMs: 1000, ...fakeTimer(10, () => appendFileSync(logPath, `${claudeLine("new", true)}\n`)),
      });
      expect(result).toMatchObject({ outcome: "final", text: "new" });
    } finally {
      cleanup();
    }
  });

  it("refuses the answer from before a resume", async () => {
    const { handle, cleanup } = waitSandbox({ logLines: [claudeLine("old", true)] });
    try {
      writeState({ ...readState(handle)!, resumedFrom: "sess-wait" });
      const error = await waitForAgentCompletion(handle, { kind: "from-start" }, { refuseOld: true, isAlive: () => true }).catch((e: CliError) => e);
      expect(error).toMatchObject({ code: "CONFLICT" });
    } finally {
      cleanup();
    }
  });
});

describe("a wait from the start of the log with a time", () => {
  const at = (line: string, timestamp: string) => JSON.stringify({ ...JSON.parse(line), timestamp });
  const after = Date.parse("2026-01-02T00:00:00.000Z");

  it.each([
    ["codex", (text: string) => codexLine(text, "final_answer")],
    ["claude", (text: string) => claudeLine(text, true)],
  ] as const)("skips each answer from before it: %s", async (provider, line) => {
    const { handle, logPath, cleanup } = waitSandbox({ provider, logLines: [at(line("OLD answer"), "2026-01-01T00:00:00.000Z")] });
    try {
      let polls = 0;
      const result = await waitForAgentCompletion(handle, { kind: "from-start", after }, {
        isAlive: () => true, timeoutMs: 1000,
        ...fakeTimer(10, () => { if (++polls === 3) appendFileSync(logPath, `${at(line("new"), "2026-01-02T00:00:01.000Z")}\n`); }),
      });
      expect(result).toMatchObject({ outcome: "final", text: "new" });
    } finally {
      cleanup();
    }
  });
});

describe("resolveSendWaitOrigin", () => {
  it("returns a cursor origin when a prior provider log exists", async () => {
    const { handle, cleanup } = waitSandbox({ logLines: [claudeLine("old", true)] });
    try {
      const origin = await resolveSendWaitOrigin(handle);
      expect(origin.kind).toBe("cursor");
    } finally {
      cleanup();
    }
  });

  it("waits from log start for a Codex pending first send, which can be a resume, for an answer from now on", async () => {
    const { handle, cleanup } = waitSandbox({ provider: "codex", sessionId: PENDING_SESSION_ID });
    try {
      const before = Date.now();
      const origin = await resolveSendWaitOrigin(handle);
      expect(origin).toEqual({ kind: "from-start", after: expect.any(Number) });
      expect((origin as { after: number }).after).toBeGreaterThanOrEqual(before);
    } finally {
      cleanup();
    }
  });

  it("waits from log start when a resolved session has no log file yet", async () => {
    // No log on disk → nothing to replay → from-start is safe.
    const { handle, cleanup } = waitSandbox({ sessionId: "resolved-sess" }); // no log written
    try {
      expect(await resolveSendWaitOrigin(handle)).toMatchObject({ kind: "from-start" });
    } finally {
      cleanup();
    }
  });

  it("FAILS (never from-start) when a pending session ALREADY has a log with an old final", async () => {
    // Reproduces the stale-answer bug: a pending sessionId whose provider log
    // already exists on disk. resolveCursor is null (id unresolved), but the log
    // is present — from-start would replay the OLD final once the hook backfills
    // the id, so this must error instead.
    const { handle, cleanup } = waitSandbox({
      sessionId: PENDING_SESSION_ID,
      logLines: [claudeLine("OLD answer", true)],
    });
    try {
      let err: CliError | undefined;
      try {
        await resolveSendWaitOrigin(handle);
      } catch (e) {
        err = e as CliError;
      }
      expect(err?.code).toBe("NOT_FOUND");
    } finally {
      cleanup();
    }
  });
});

describe("parseWaitArgs", () => {
  it("accepts a handle with --from-start", () => {
    expect(parseWaitArgs(["h", "--from-start"])).toEqual({ handle: "h", origin: { kind: "from-start" }, timeoutMs: undefined });
  });

  it("accepts a handle with --cursor + --offset and --timeout-ms", () => {
    expect(parseWaitArgs(["h", "--cursor", "oc1_x", "--offset", "5", "--timeout-ms", "200"])).toEqual({
      handle: "h",
      origin: { kind: "cursor", token: "oc1_x", offset: 5 },
      timeoutMs: 200,
    });
  });

  it("requires a handle", () => {
    expect(() => parseWaitArgs(["--from-start"])).toThrow();
  });

  it.each([[["h"]], [["h", "--idle"]], [["h", "--json"]]])("%j waits until the session is idle", (args) => {
    expect(parseWaitArgs(args)).toEqual({ handle: "h", origin: { kind: "idle" }, timeoutMs: undefined });
  });

  it("rejects mixing --from-start with --cursor/--offset", () => {
    expect(() => parseWaitArgs(["h", "--from-start", "--cursor", "oc1_x", "--offset", "5"])).toThrow();
  });

  it("rejects --cursor without --offset and --offset without --cursor", () => {
    expect(() => parseWaitArgs(["h", "--cursor", "oc1_x"])).toThrow();
    expect(() => parseWaitArgs(["h", "--offset", "5"])).toThrow();
  });

  it("rejects unknown flags and a bad offset", () => {
    expect(() => parseWaitArgs(["h", "--from-start", "--bogus"])).toThrow();
    expect(() => parseWaitArgs(["h", "--cursor", "oc1_x", "--offset", "abc"])).toThrow();
  });
});

describe("parseTimeoutMs", () => {
  it("accepts positive integers", () => {
    expect(parseTimeoutMs("1")).toBe(1);
    expect(parseTimeoutMs("60000")).toBe(60000);
  });

  it("rejects missing, zero, negative, and non-numeric values", () => {
    for (const bad of [undefined, "", "0", "-5", "abc", "1.5"]) {
      expect(() => parseTimeoutMs(bad as string | undefined)).toThrow();
    }
  });
});

describe("the lines of a log", () => {
  it("end at a newline only, also over the end of a chunk", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaco-lines-"));
    try {
      const path = join(dir, "log");
      const lines = ["a\u2028b\u2029c", "", "é".repeat(200_000), "last"];
      writeFileSync(path, lines.join("\n"));
      const read = async (from?: number, to?: number) => {
        const all: string[] = [];
        for await (const line of readLines(path, from, to)) all.push(line);
        return all;
      };
      expect(await read()).toEqual(lines);
      expect(await read(0, Buffer.byteLength(`${lines[0]}\n`))).toEqual([lines[0]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a frame of output-follow has none of the other line ends", async () => {
    const { handle, cleanup } = waitSandbox({ logLines: [claudeLine("one\u2028two\u2029", true)] });
    try {
      const frames: string[] = [];
      await runOutputFollow({ handle, offset: 0, maxLifetimeMs: 50 }, { write: (line) => frames.push(line) });
      expect(frames.join("")).not.toMatch(/[\u2028\u2029]/);
      expect(JSON.parse(frames[0]!)).toMatchObject({ event: { kind: "final", text: "one\u2028two" } });
    } finally {
      cleanup();
    }
  });
});
