/** Tests for `yaco agent hook-event` — pure logic and end-to-end.
 *
 *  Pure tests cover applyHookEvent() state transitions directly. End-to-end
 *  tests exercise the CLI handler against a temp state file via stdin.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from "fs";
import { spawn } from "child_process";
import { join } from "path";
import { tmpdir } from "os";
import {
  applyHookEvent,
  processHookEvent,
  runHookEventForSession,
  STOP_DEBOUNCE_MS,
} from "../src/lib/core/agent/hook-event.ts";
import { handleHookEvent } from "../src/commands/agent/hook-event.ts";
import { writeState, readState, statePath } from "../src/lib/core/agent/session-state.ts";
import { applyPromptEvent, readOpenPromptsSync } from "../src/lib/core/agent/prompt-store.ts";
import { CODEX_PLAN } from "../src/lib/core/agent/prompts.ts";
import { readOrigins } from "../src/lib/core/agent/origin-read.ts";

/** One durable origin record, through the chunked reader the history window uses. */
const readOrigin = async (sessionId: string) => (await readOrigins([sessionId])).get(sessionId) ?? null;
import {
  clampNotice,
  NOTICE_MAX,
  setStatus,
  type HookEvent,
  type SessionState,
} from "../src/lib/core/agent/model.ts";
import { isOk } from "../src/lib/core/result.ts";

function makeState(overrides: Partial<SessionState> = {}): SessionState {
  return {
    handle: "hook-test",
    provider: "claude",
    sessionPath: "/tmp/whatever",
    pid: 0,
    sessionId: "",
    status: "starting",
    createdAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

/** Delay between `fire()` and the rival's write. The child is already running by
 *  then and writes in-process, so this is a signal-to-write delay, not a process
 *  launch: it only has to outlast the microseconds the debounce needs to take its
 *  baseline read, and stay well inside STOP_DEBOUNCE_MS. */
const RIVAL_WRITE_DELAY_MS = STOP_DEBOUNCE_MS / 4;

/** Children armed by armRivalWrite, awaited by settleRivals() before the temp dir goes. */
const rivals: ReturnType<typeof spawn>[] = [];

interface RivalWriter {
  /** Hand the child its payload. Returns once the byte is queued; call it
   *  immediately before the code that opens the debounce window. */
  fire: () => void;
  /** Resolve once the rival's write is on disk, asserting it actually landed
   *  inside the window it was aimed at. Without this the test can pass for the
   *  wrong reason: a rival that lands *after* a broken Stop committed `idle` but
   *  before the assertion re-reads the file looks exactly like a back-off. */
  confirmLandedInWindow: () => Promise<void>;
}

/** Arm a rival writer: a separate process that overwrites the state file mid-debounce.
 *  The debounce's sleepSync blocks this thread but not other processes, which is
 *  exactly the race the debounce defends against (two provider hooks running
 *  concurrently as separate processes).
 *
 *  Resolves once the child has printed `ready` — it has execed, loaded, and is
 *  waiting on stdin — so the whole process launch is paid for BEFORE the window
 *  opens. Nothing inside the window forks: the child writes and renames in-process
 *  (node, not a shell), the same atomic shape writeState uses. */
async function armRivalWrite(handle: string, newState: SessionState): Promise<RivalWriter> {
  const script = `
    const { writeFileSync, renameSync } = require("fs");
    const path = ${JSON.stringify(statePath(handle))};
    let buf = "";
    process.stdout.write("ready\\n");
    // Stdin closed without a payload (never fired) → exit without writing.
    process.stdin.on("end", () => process.exit(0));
    process.stdin.on("data", (chunk) => {
      buf += chunk;
      if (!buf.includes("\\n")) return;
      const payload = buf.trim();
      setTimeout(() => {
        writeFileSync(path + ".rival", payload);
        renameSync(path + ".rival", path);
        process.stdout.write(Date.now() + "\\n");   // the landing witness
      }, ${RIVAL_WRITE_DELAY_MS});
    });
  `;
  const child = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "pipe"] });
  rivals.push(child);
  const lines = readLines(child);
  await lines();                                    // "ready"

  let firedAt = 0;
  return {
    fire: () => {
      firedAt = Date.now();
      child.stdin!.write(JSON.stringify(newState) + "\n");
    },
    confirmLandedInWindow: async () => {
      const landing = Number(await lines()) - firedAt;
      expect(landing).toBeGreaterThan(0);
      expect(landing).toBeLessThan(STOP_DEBOUNCE_MS);
    },
  };
}

/** Read the child's stdout one line at a time: each call resolves with the next line.
 *  A child that dies before its next line rejects the read with whatever it put on
 *  stderr — otherwise a failed write would hang the reader until the vitest timeout
 *  and report nothing about why. */
function readLines(child: ReturnType<typeof spawn>): () => Promise<string> {
  const pending: string[] = [];
  const waiting: { resolve: (line: string) => void; reject: (e: Error) => void }[] = [];
  let buf = "";
  let dead: Error | null = null;
  let stderr = "";
  child.stderr!.on("data", (chunk) => { stderr += chunk; });
  child.stdout!.on("data", (chunk) => {
    buf += chunk;
    for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      const next = waiting.shift();
      if (next) next.resolve(line);
      else pending.push(line);
    }
  });
  const die = (reason: string) => {
    dead = new Error(`rival writer ${reason}${stderr ? `: ${stderr.trim()}` : ""}`);
    while (waiting.length) waiting.shift()!.reject(dead);
  };
  child.on("error", (e) => die(`failed to start: ${e.message}`));
  // `close`, not `exit`: it fires after stdout is drained, so a line already in
  // flight is never lost to a rejection.
  child.on("close", (code, signal) => die(`exited (code ${code}, signal ${signal})`));
  return () => new Promise<string>((resolve, reject) => {
    const line = pending.shift();
    if (line !== undefined) resolve(line);
    else if (dead) reject(dead);
    else waiting.push({ resolve, reject });
  });
}

/** Let every armed rival finish before its temp dir is removed. A child still in
 *  flight when afterEach rmSync's the dir is the ENOTEMPTY this suite used to hit,
 *  and a detached one outlives the whole file. */
async function settleRivals(): Promise<void> {
  await Promise.all(rivals.splice(0).map((child) => new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.on("exit", () => resolve());
    child.stdin!.end();
  })));
}

describe("applyHookEvent", () => {
  it("transitions starting → idle on SessionStart", () => {
    const next = applyHookEvent(makeState({ status: "starting" }), "SessionStart", "", true);
    expect(next?.status).toBe("idle");
  });

  it("stores session_id on SessionStart", () => {
    const next = applyHookEvent(makeState({ status: "starting" }), "SessionStart", "abc-123", true);
    expect(next?.sessionId).toBe("abc-123");
  });

  it("guards SessionStart when already processing (Codex edge case)", () => {
    const next = applyHookEvent(makeState({ status: "processing", sessionId: "x" }), "SessionStart", "x", true);
    expect(next).toBeNull();
  });

  it("takes the id of a new thread while processing", () => {
    const state = makeState({ status: "processing", sessionId: "old" });
    const start = (id: string) => applyHookEvent(state, "SessionStart", id, true);
    expect(start("new")).toEqual({ ...state, sessionId: "new" });
    expect(start("old")).toBeNull();
    expect(start("")).toBeNull();
  });

  it("transitions idle → processing on UserPromptSubmit", () => {
    const next = applyHookEvent(makeState({ status: "idle" }), "UserPromptSubmit", "", true);
    expect(next?.status).toBe("processing");
  });

  it("transitions processing → idle on Stop", () => {
    const next = applyHookEvent(makeState({ status: "processing" }), "Stop", "", true);
    expect(next?.status).toBe("idle");
  });

  it("transitions processing → idle on StopFailure", () => {
    const next = applyHookEvent(makeState({ status: "processing" }), "StopFailure", "", true);
    expect(next?.status).toBe("idle");
  });

  it("PostToolUse sets status to processing", () => {
    const next = applyHookEvent(makeState({ status: "idle" }), "PostToolUse", "", true);
    expect(next?.status).toBe("processing");
  });

  it("PreToolUse sets status to processing", () => {
    const next = applyHookEvent(makeState({ status: "idle" }), "PreToolUse", "", true);
    expect(next?.status).toBe("processing");
  });

  it.each(["PreCompact", "PostCompact"] as const)("%s keeps the current status", (event) => {
    expect(applyHookEvent(makeState({ status: "idle" }), event, "", true)).toBeNull();
    expect(applyHookEvent(makeState({ status: "processing" }), event, "", true)).toBeNull();
  });

  const compact = (state: SessionState, event: HookEvent, trigger = "manual") =>
    applyHookEvent(state, event, "s1", true, undefined, undefined, undefined, undefined, trigger) ?? state;

  it("an automatic compaction keeps the current status", () => {
    const state = makeState({ status: "processing" });
    for (const event of ["PreCompact", "SessionStart", "PostCompact"] as const) expect(compact(state, event, "auto").status).toBe("processing");
  });

  it("a compaction is known while it runs, also one in a turn", () => {
    const auto = compact(makeState({ status: "processing" }), "PreCompact", "auto");
    expect(auto.compacting).toBe(true);
    expect(compact(auto, "PostCompact", "auto")).not.toHaveProperty("compacting");
    expect(applyHookEvent(auto, "PreToolUse", "s1", true, undefined, "Bash")).not.toHaveProperty("compacting"); // Its end was lost.
    expect(applyHookEvent(auto, "Stop", "s1", true)).not.toHaveProperty("compacting");
    const manual = compact(makeState({ status: "idle" }), "PreCompact");
    expect(manual.compacting).toBe(true);
    expect(compact(manual, "PostCompact")).not.toHaveProperty("compacting");
  });

  it("a `/compact` works until it ends, also after an interrupted turn", () => {
    const interrupted = applyHookEvent(makeState({ status: "idle" }), "UserPromptSubmit", "s1", true, undefined, undefined, undefined, "t1")!;
    for (const start of [makeState({ status: "idle" }), makeState({ status: "processing" }), interrupted]) {
      const working = compact(compact(start, "PreCompact"), "SessionStart");
      expect(working.status).toBe("processing");
      expect(compact(working, "PostCompact").status).toBe("idle");
    }
  });

  it.each([
    ["an answer", { notice: "Done." }],
    ["a usage limit", { notice: "weekly limit", idleReason: "limit" as const }],
    ["an interrupt", { idleReason: "interrupted" as const }],
  ])("a `/compact` is no turn: the idle with %s comes back as it was", (_what, over) => {
    const idle = makeState({ status: "idle", statusEnteredAt: "2026-12-25T00:00:00.000Z", ...over });
    expect(compact(compact(idle, "PreCompact"), "PostCompact")).toEqual(idle);
    const stopped = { ...compact(idle, "PreCompact") };
    setStatus(stopped, "idle"); // The check of a stale `processing`, when the compact was stopped.
    expect(stopped).toEqual(idle);
  });

  it("a turn after a `/compact` that never ended has an end of its own", () => {
    const idle = makeState({ status: "idle", statusEnteredAt: "2026-12-25T00:00:00.000Z", notice: "old" });
    for (const event of ["UserPromptSubmit", "PreToolUse", "Stop"] as const) {
      const next = applyHookEvent(compact(idle, "PreCompact"), event, "s1", true)!;
      setStatus(next, "idle");
      expect(next.notice, event).toBeUndefined();
      expect(next.statusEnteredAt, event).not.toBe(idle.statusEnteredAt);
    }
  });

  it("a `/compact` leaves a turn that was interrupted: its late events change nothing", () => {
    const interrupted = applyHookEvent(makeState({ status: "idle" }), "UserPromptSubmit", "s1", true, undefined, undefined, undefined, "t1")!;
    const done = compact(compact(interrupted, "PreCompact"), "PostCompact");
    expect(applyHookEvent(done, "PostToolUse", "s1", true, undefined, "Bash", undefined, "t1")).toBeNull();
  });

  it("a late end of a `/compact` does not end the turn after it", () => {
    const next = applyHookEvent(compact(makeState({ status: "idle" }), "PreCompact"), "UserPromptSubmit", "s1", true, undefined, undefined, undefined, "t2")!;
    expect(compact(next, "PostCompact").status).toBe("processing");
  });

  it("PermissionRequest sets status to blocked(permission)", () => {
    const next = applyHookEvent(makeState({ status: "processing" }), "PermissionRequest", "", true);
    expect(next?.status).toBe("blocked");
    expect(next?.blockReason).toBe("permission");
  });

  it("Notification with idle_prompt sets status to idle", () => {
    const next = applyHookEvent(makeState({ status: "processing" }), "Notification", "", true, "idle_prompt");
    expect(next?.status).toBe("idle");
  });

  it("Notification with permission_prompt sets status to blocked(permission)", () => {
    const next = applyHookEvent(makeState({ status: "processing" }), "Notification", "", true, "permission_prompt");
    expect(next?.status).toBe("blocked");
    expect(next?.blockReason).toBe("permission");
  });

  it("Notification with unknown type is no-op", () => {
    const next = applyHookEvent(makeState({ status: "processing" }), "Notification", "", true, "auth_success");
    expect(next).toBeNull();
  });

  it("SessionEnd skips write when tmux session is dead", () => {
    const next = applyHookEvent(makeState({ status: "processing" }), "SessionEnd", "", false);
    expect(next).toBeNull();
  });

  it("SessionEnd writes idle when tmux session is alive", () => {
    const next = applyHookEvent(makeState({ status: "processing" }), "SessionEnd", "", true);
    expect(next?.status).toBe("idle");
  });
});

describe("applyHookEvent — blocked transitions", () => {
  it("PreToolUse with a question tool enters blocked(question)", () => {
    const next = applyHookEvent(
      makeState({ status: "processing" }), "PreToolUse", "", true, undefined, "AskUserQuestion",
    );
    expect(next?.status).toBe("blocked");
    expect(next?.blockReason).toBe("question");
  });

  it("PreToolUse with Codex request_user_input enters blocked(question)", () => {
    const next = applyHookEvent(
      makeState({ status: "processing" }), "PreToolUse", "", true, undefined, "request_user_input",
    );
    expect(next?.status).toBe("blocked");
    expect(next?.blockReason).toBe("question");
  });

  it("PreToolUse with a non-question tool stays processing (no reason)", () => {
    const next = applyHookEvent(
      makeState({ status: "idle" }), "PreToolUse", "", true, undefined, "Bash",
    );
    expect(next?.status).toBe("processing");
    expect(next?.blockReason).toBeUndefined();
  });

  it("PermissionRequest on a question tool enters blocked(question), not permission", () => {
    // Claude fires PermissionRequest for AskUserQuestion (auto-approved) — it
    // must classify as a question, not a permission prompt.
    const next = applyHookEvent(
      makeState({ status: "processing" }), "PermissionRequest", "", true, undefined, "AskUserQuestion",
    );
    expect(next?.status).toBe("blocked");
    expect(next?.blockReason).toBe("question");
  });

  it("Notification(permission_prompt) does not downgrade an active blocked(question)", () => {
    // Claude fires permission_prompt while waiting on a question too; it must
    // not overwrite the question block with a permission block (last-event-wins).
    const next = applyHookEvent(
      makeState({ status: "blocked", blockReason: "question" }), "Notification", "", true, "permission_prompt",
    );
    expect(next).toBeNull();
  });

  it("Notification(permission_prompt) still blocks(permission) from a non-question state", () => {
    const next = applyHookEvent(
      makeState({ status: "blocked", blockReason: "permission" }), "Notification", "", true, "permission_prompt",
    );
    expect(next?.status).toBe("blocked");
    expect(next?.blockReason).toBe("permission");
  });

  it("PostToolUse on a question tool exits blocked(question) → processing", () => {
    const next = applyHookEvent(
      makeState({ status: "blocked", blockReason: "question" }),
      "PostToolUse", "", true, undefined, "AskUserQuestion",
    );
    expect(next?.status).toBe("processing");
    expect(next?.blockReason).toBeUndefined();
  });

  it("PostToolUseFailure on a question tool exits blocked(question) → processing", () => {
    // A cancelled/failed AskUserQuestion must not strand blocked(question).
    const next = applyHookEvent(
      makeState({ status: "blocked", blockReason: "question" }),
      "PostToolUseFailure", "", true, undefined, "AskUserQuestion",
    );
    expect(next?.status).toBe("processing");
    expect(next?.blockReason).toBeUndefined();
  });

  it("implicit clear: a Stop after blocked(question) → idle (no reason)", () => {
    const next = applyHookEvent(
      makeState({ status: "blocked", blockReason: "question" }), "Stop", "", true,
    );
    expect(next?.status).toBe("idle");
    expect(next?.blockReason).toBeUndefined();
  });

  it("implicit clear: UserPromptSubmit after blocked(permission) → processing (no reason)", () => {
    const next = applyHookEvent(
      makeState({ status: "blocked", blockReason: "permission" }), "UserPromptSubmit", "", true,
    );
    expect(next?.status).toBe("processing");
    expect(next?.blockReason).toBeUndefined();
  });

  it("setStatus clears a prior interrupt idleReason on every status edge", () => {
    const state = makeState({
      status: "idle",
      idleReason: "interrupted",
      statusEnteredAt: "2026-06-01T00:00:00.000Z",
    });

    setStatus(state, "processing");

    expect(state.status).toBe("processing");
    expect(state.idleReason).toBeUndefined();
  });

  it("SessionStart does NOT clear blocked(permission)", () => {
    const next = applyHookEvent(
      makeState({ status: "blocked", blockReason: "permission", sessionId: "x" }), "SessionStart", "x", true,
    );
    expect(next).toBeNull();
  });

  it("SessionStart does NOT clear blocked(question)", () => {
    const next = applyHookEvent(
      makeState({ status: "blocked", blockReason: "question", sessionId: "x" }), "SessionStart", "x", true,
    );
    expect(next).toBeNull();
  });

  it("SessionStart DOES clear blocked(trust) → idle", () => {
    const next = applyHookEvent(
      makeState({ status: "blocked", blockReason: "trust" }), "SessionStart", "boot-id", true,
    );
    expect(next?.status).toBe("idle");
    expect(next?.blockReason).toBeUndefined();
    expect(next?.sessionId).toBe("boot-id");
  });
});

describe("applyHookEvent — notice capture (line-2 content)", () => {
  const ASK = { questions: [{ question: "Ship v1 or wait for review?", header: "Release" }] };

  it("PreToolUse(AskUserQuestion) sets notice = the question", () => {
    const next = applyHookEvent(
      makeState({ status: "processing" }), "PreToolUse", "", true, undefined, "AskUserQuestion", ASK,
    );
    expect(next?.blockReason).toBe("question");
    expect(next?.notice).toBe("Ship v1 or wait for review?");
  });

  it("Codex request_user_input carries the same questions[] shape → notice", () => {
    const next = applyHookEvent(
      makeState({ status: "processing" }), "PreToolUse", "", true, undefined, "request_user_input", ASK,
    );
    expect(next?.blockReason).toBe("question");
    expect(next?.notice).toBe("Ship v1 or wait for review?");
  });

  it("PermissionRequest(Bash) sets notice = `Bash: <command>`", () => {
    const next = applyHookEvent(
      makeState({ status: "processing" }), "PermissionRequest", "", true, undefined, "Bash",
      { command: "git push origin main" },
    );
    expect(next?.blockReason).toBe("permission");
    expect(next?.notice).toBe("Bash: git push origin main");
  });

  it("Codex exec_command permission sets notice = `exec_command: <cmd>`", () => {
    const next = applyHookEvent(
      makeState({ status: "processing" }), "PermissionRequest", "", true, undefined, "exec_command",
      { cmd: "rm -rf build" },
    );
    expect(next?.notice).toBe("exec_command: rm -rf build");
  });

  it("a patch of Codex is named by its files", () => {
    const command = "*** Begin Patch\n*** Update File: a.md\n@@\n+hello\n*** Add File: b.md\n+x\n*** End Patch";
    const next = applyHookEvent(makeState({ status: "processing" }), "PermissionRequest", "", true, undefined, "apply_patch", { command });
    expect(next?.notice).toBe("apply_patch: a.md, b.md");
  });

  it("PermissionRequest(Edit) keys on file_path", () => {
    const next = applyHookEvent(
      makeState({ status: "processing" }), "PermissionRequest", "", true, undefined, "Edit",
      { file_path: "/repo/src/main.ts" },
    );
    expect(next?.notice).toBe("Edit: /repo/src/main.ts");
  });

  it("a string[] arg (Codex command array) renders as one line", () => {
    const next = applyHookEvent(
      makeState({ status: "processing" }), "PermissionRequest", "", true, undefined, "exec_command",
      { command: ["bash", "-lc", "echo hi"] },
    );
    expect(next?.notice).toBe("exec_command: bash -lc echo hi");
  });

  it("Notification(permission_prompt) AFTER PermissionRequest preserves the notice", () => {
    let s = applyHookEvent(
      makeState({ status: "processing" }), "PermissionRequest", "", true, undefined, "Bash",
      { command: "git push" },
    )!;
    expect(s.notice).toBe("Bash: git push");
    // A later payload-less permission_prompt is the SAME state (no transition) and
    // carries no tool_input → it must not erase the filled notice.
    s = applyHookEvent(s, "Notification", "", true, "permission_prompt")!;
    expect(s.status).toBe("blocked");
    expect(s.notice).toBe("Bash: git push");
  });

  it("permission_prompt FIRST (empty) then PermissionRequest fills the notice", () => {
    let s = applyHookEvent(
      makeState({ status: "processing" }), "Notification", "", true, "permission_prompt",
    )!;
    expect(s.notice).toBeUndefined();
    s = applyHookEvent(s, "PermissionRequest", "", true, undefined, "Bash", { command: "git push" })!;
    expect(s.notice).toBe("Bash: git push");
  });

  it("a payload-less PermissionRequest re-affirmation does NOT degrade a richer notice", () => {
    let s = applyHookEvent(
      makeState({ status: "processing" }), "PermissionRequest", "", true, undefined, "Bash", { command: "git push" },
    )!;
    expect(s.notice).toBe("Bash: git push");
    // Same (status, reason) → no transition; a payload-less re-fire must leave the
    // richer notice intact, not overwrite it with the bare tool name.
    s = applyHookEvent(s, "PermissionRequest", "", true, undefined, "Bash")!;
    expect(s.notice).toBe("Bash: git push");
  });

  it("(F1) blocked(question) → blocked(permission) re-stamps generation + drops old notice", () => {
    const OLD = "2020-01-01T00:00:00.000Z";
    // No command arg → notice falls back to the bare tool name; the key point is
    // the stale question text never leaks into the new permission block, and the
    // generation key is freshly stamped.
    const next = applyHookEvent(
      makeState({ status: "blocked", blockReason: "question", statusEnteredAt: OLD, notice: "old question?" }),
      "PermissionRequest", "", true, undefined, "Bash",
    )!;
    expect(next.blockReason).toBe("permission");
    expect(next.statusEnteredAt).not.toBe(OLD); // fresh generation
    expect(next.notice).toBe("Bash"); // NOT "old question?"
  });

  it("(F1) blocked(question) → blocked(permission) WITH payload fills the new notice", () => {
    const OLD = "2020-01-01T00:00:00.000Z";
    const next = applyHookEvent(
      makeState({ status: "blocked", blockReason: "question", statusEnteredAt: OLD, notice: "old question?" }),
      "PermissionRequest", "", true, undefined, "Bash", { command: "git push" },
    )!;
    expect(next.statusEnteredAt).not.toBe(OLD);
    expect(next.notice).toBe("Bash: git push");
  });

  it("(F1) blocked(trust) → blocked(permission) re-stamps + fills", () => {
    const OLD = "2020-01-01T00:00:00.000Z";
    const next = applyHookEvent(
      makeState({ status: "blocked", blockReason: "trust", statusEnteredAt: OLD }),
      "PermissionRequest", "", true, undefined, "Bash", { command: "git push" },
    )!;
    expect(next.blockReason).toBe("permission");
    expect(next.statusEnteredAt).not.toBe(OLD);
    expect(next.notice).toBe("Bash: git push");
  });

  it("PostToolUse → processing clears a stale question notice", () => {
    const next = applyHookEvent(
      makeState({ status: "blocked", blockReason: "question", notice: "Ship it?" }),
      "PostToolUse", "", true, undefined, "AskUserQuestion",
    )!;
    expect(next.status).toBe("processing");
    expect(next.notice).toBeUndefined();
  });

  it("missing/empty tool_input leaves notice cleared (no crash)", () => {
    const q = applyHookEvent(makeState({ status: "processing" }), "PreToolUse", "", true, undefined, "AskUserQuestion", {})!;
    expect(q.notice).toBeUndefined();
    const p = applyHookEvent(makeState({ status: "processing" }), "PermissionRequest", "", true, undefined, "Bash")!;
    // No args → fall back to the bare tool name.
    expect(p.notice).toBe("Bash");
  });
});

describe("setStatus — notice lifecycle (unified edge predicate)", () => {
  it("clears notice on a status transition", () => {
    const s = makeState({ status: "idle", notice: "Your turn: done." });
    setStatus(s, "processing");
    expect(s.notice).toBeUndefined();
  });

  it("preserves notice on a same-(status,reason) re-affirmation", () => {
    const s = makeState({ status: "blocked", blockReason: "permission", notice: "Bash: git push", statusEnteredAt: "2020-01-01T00:00:00.000Z" });
    setStatus(s, "blocked", "permission");
    expect(s.notice).toBe("Bash: git push");
    expect(s.statusEnteredAt).toBe("2020-01-01T00:00:00.000Z"); // no re-stamp
  });

  it("clears notice + re-stamps on a blocked-reason change", () => {
    const OLD = "2020-01-01T00:00:00.000Z";
    const s = makeState({ status: "blocked", blockReason: "question", notice: "Ship it?", statusEnteredAt: OLD });
    setStatus(s, "blocked", "permission");
    expect(s.notice).toBeUndefined();
    expect(s.statusEnteredAt).not.toBe(OLD);
  });

  it("clears notice on a crash transition (mark-crashed path)", () => {
    const s = makeState({ status: "processing", notice: "still working" });
    setStatus(s, "crashed");
    expect(s.notice).toBeUndefined();
  });
});

describe("clampNotice — sanitize + clamp", () => {
  it("strips ANSI and control chars and collapses whitespace", () => {
    expect(clampNotice("[31mred[0m\tand\nnewlines")).toBe("red and newlines");
  });

  it("clamps to NOTICE_MAX with an ellipsis", () => {
    const long = "x".repeat(NOTICE_MAX + 50);
    const out = clampNotice(long);
    expect(out.length).toBe(NOTICE_MAX + 1); // 200 chars + the ellipsis
    expect(out.endsWith("…")).toBe(true);
  });

  it("cuts on a codepoint boundary so a non-BMP char is never split", () => {
    const out = clampNotice("a".repeat(NOTICE_MAX - 1) + "😀extra");
    // 199 ASCII + the emoji = 200 codepoints kept, then the ellipsis. The emoji
    // must survive whole (no lone surrogate, which would be invalid UTF-8 in the
    // durable events.jsonl).
    expect([...out].length).toBe(NOTICE_MAX + 1);
    expect(out.endsWith("😀…")).toBe(true);
  });

  it("returns empty for all-control input", () => {
    expect(clampNotice("")).toBe("");
  });
});

describe("processHookEvent (with stub handle/state)", () => {
  it("returns null for unknown event names", () => {
    const next = processHookEvent(makeState(), "NotAnEvent", {});
    expect(next).toBeNull();
  });
});

describe("yaco agent hook-event CLI handler", () => {
  it("returns help on --help", async () => {
    const result = await handleHookEvent(["--help"]);
    expect(isOk(result)).toBe(true);
    if (isOk(result)) {
      expect((result.value as { help: string }).help).toContain("hook-event");
    }
  });

  it("rejects missing event name with USAGE", async () => {
    let threw = false;
    try {
      await handleHookEvent([]);
    } catch (e: any) {
      threw = true;
      expect(e?.code).toBe("USAGE");
    }
    expect(threw).toBe(true);
  });
});

describe("hook-event origin recording", () => {
  const ORIGINAL_AGENT_DIR = process.env["YACO_AGENT_SESSIONS_DIR"];
  const ORIGINAL_YACO_HOME = process.env["YACO_HOME"];
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "yaco-hook-origin-"));
    process.env["YACO_AGENT_SESSIONS_DIR"] = join(dir, "sessions");
    process.env["YACO_HOME"] = join(dir, "home");
    mkdirSync(process.env["YACO_AGENT_SESSIONS_DIR"], { recursive: true });
  });

  afterEach(() => {
    if (ORIGINAL_AGENT_DIR === undefined) delete process.env["YACO_AGENT_SESSIONS_DIR"];
    else process.env["YACO_AGENT_SESSIONS_DIR"] = ORIGINAL_AGENT_DIR;
    if (ORIGINAL_YACO_HOME === undefined) delete process.env["YACO_HOME"];
    else process.env["YACO_HOME"] = ORIGINAL_YACO_HOME;
    rmSync(dir, { recursive: true, force: true });
  });

  it("records origin when a hook backfills a real session id", async () => {
    const handle = "origin-hook";
    writeState(makeState({
      handle,
      sessionId: "pending:awaiting-first-prompt",
      spawnedBy: "agent",
      parentSession: "parent",
    }));

    await runHookEventForSession(readState(handle)!, "UserPromptSubmit", {
      hook_event_name: "UserPromptSubmit",
      session_id: "hook-real-id",
    });

    expect(await readOrigin("hook-real-id")).toMatchObject({
      sessionId: "hook-real-id",
      spawnedBy: "agent",
      parentSession: "parent",
      firstHandle: handle,
    });
  });

  it("does not record origin on hook writes after the id was already resolved", async () => {
    const handle = "origin-existing";
    writeState(makeState({
      handle,
      status: "processing",
      sessionId: "already-real",
      spawnedBy: "agent",
      parentSession: "parent",
    }));

    await runHookEventForSession(readState(handle)!, "Stop", { hook_event_name: "Stop" });

    expect(await readOrigin("already-real")).toBeNull();
  });
});

describe("Stop debounce — runHookEventForSession", () => {
  // Redirect session-state I/O to a tmp dir so the debounce loop reads/writes
  // a real on-disk file (which is exactly the contract the debounce protects).
  const ORIGINAL = process.env["YACO_AGENT_SESSIONS_DIR"];
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "yaco-stop-debounce-"));
    process.env["YACO_AGENT_SESSIONS_DIR"] = dir;
  });

  afterEach(async () => {
    await settleRivals();
    if (ORIGINAL === undefined) delete process.env["YACO_AGENT_SESSIONS_DIR"];
    else process.env["YACO_AGENT_SESSIONS_DIR"] = ORIGINAL;
    rmSync(dir, { recursive: true, force: true });
  });

  it("commits Stop → idle when no concurrent mutation lands during the window", async () => {
    const handle = "debounce-stable";
    writeState(makeState({ handle, status: "processing" }));
    await runHookEventForSession(readState(handle)!, "Stop", { hook_event_name: "Stop" });
    expect(readState(handle)?.status).toBe("idle");
  });

  it("backs off when a fresher event mutates state during the debounce window", async () => {
    const handle = "debounce-race";
    // Simulating: turn N Stop fires. Mid-debounce, turn N+1 UserPromptSubmit
    // lands and writes processing. Stop's post-sleep re-read sees the mutation
    // and aborts; the processing state from N+1 is preserved.
    writeState(makeState({
      handle,
      status: "processing",
      sessionId: "turn-N",
    }));

    const rival = await armRivalWrite(
      handle,
      makeState({ handle, status: "processing", sessionId: "turn-N+1" }),
    );

    rival.fire();
    await runHookEventForSession(readState(handle)!, "Stop", { hook_event_name: "Stop" });
    await rival.confirmLandedInWindow();

    const after = readState(handle);
    expect(after?.status).toBe("processing");
    expect(after?.sessionId).toBe("turn-N+1");
  });

  it("ends the turn when only the parent had a `/clear` meanwhile", async () => {
    const child = makeState({ handle: "child-stop", status: "processing", parentSession: "lead", parentCreatedAt: "p", parentSessionId: "before" });
    writeState(child);
    const rival = await armRivalWrite("child-stop", { ...child, parentSessionId: "after" });
    rival.fire();
    await runHookEventForSession(child, "Stop", { hook_event_name: "Stop" });
    await rival.confirmLandedInWindow();
    expect(readState("child-stop")).toMatchObject({ status: "idle", parentSessionId: "after" });
  });

  it("StopFailure honors the same debounce", async () => {
    const handle = "debounce-failure";
    writeState(makeState({
      handle,
      status: "processing",
      sessionId: "turn-N",
    }));

    const rival = await armRivalWrite(
      handle,
      makeState({ handle, status: "processing", sessionId: "turn-N+1" }),
    );

    rival.fire();
    await runHookEventForSession(readState(handle)!, "StopFailure", { hook_event_name: "StopFailure" });
    await rival.confirmLandedInWindow();

    const after = readState(handle);
    expect(after?.status).toBe("processing");
    expect(after?.sessionId).toBe("turn-N+1");
  });
});

describe("late events of a turn that is over", () => {
  /** The states after these events of one session, as its hook processes see them. */
  function play(...events: [name: string, turn: string | undefined, extra?: object][]): SessionState {
    return events.reduce((state, [name, turn, extra]) =>
      processHookEvent(state, name, { ...(turn && { prompt_id: turn }), tool_name: "Bash", ...extra }) ?? state,
    makeState({ status: "idle" }));
  }

  it("a Stop of turn A does not end turn B, which was sent while A still ran", () => {
    const state = play(["UserPromptSubmit", "A"], ["UserPromptSubmit", "B"], ["Stop", "A"]);
    expect(state).toMatchObject({ status: "processing", turn: { id: "B" } });
    expect(play(["UserPromptSubmit", "A"], ["UserPromptSubmit", "B"], ["StopFailure", "A"]).status).toBe("processing");
  });

  it("a Stop of turn A does not end the work that a send has announced", () => {
    const idle = play(["UserPromptSubmit", "A"], ["Stop", "A"]);
    setStatus(idle, "processing");
    expect(processHookEvent(idle, "Stop", { prompt_id: "A" })).toBeNull();
  });

  it("a PostToolUse after the Stop of its turn leaves the session idle", () => {
    for (const post of ["PostToolUse", "PostToolUseFailure"]) {
      expect(play(["UserPromptSubmit", "A"], ["PreToolUse", "A"], ["Stop", "A"], [post, "A"]).status).toBe("idle");
      expect(play(["Stop", "A"], [post, "A"]).status).toBe("idle");
    }
  });

  it("a PostToolUse or PreToolUse of turn A does not take away what turn B asks", () => {
    for (const late of ["PostToolUse", "PreToolUse"]) {
      expect(play(["UserPromptSubmit", "A"], ["UserPromptSubmit", "B"], ["PermissionRequest", "B"], [late, "A"]))
        .toMatchObject({ status: "blocked", turn: { id: "B" } });
    }
  });

  it("holds after the next turn has ended too", () => {
    const ended = play(["UserPromptSubmit", "A"], ["PreToolUse", "A"], ["UserPromptSubmit", "B"], ["Stop", "B"]);
    for (const late of ["PostToolUse", "PostToolUseFailure", "PreToolUse"]) {
      expect(processHookEvent(ended, late, { prompt_id: "A", tool_name: "Bash" })).toBeNull();
    }
    const asks: [string, string][] = [["UserPromptSubmit", "A"], ["UserPromptSubmit", "B"], ["Stop", "B"], ["UserPromptSubmit", "C"], ["PermissionRequest", "C"]];
    for (const late of ["PostToolUse", "PreToolUse", "Stop"]) expect(play(...asks, [late, "A"]).status).toBe("blocked");
  });

  it("a Stop of an older turn does not take the right to go on from the last one", () => {
    const state = play(["UserPromptSubmit", "A"], ["UserPromptSubmit", "B"], ["Stop", "B"], ["Stop", "A"], ["PreToolUse", "B"]);
    expect(state).toMatchObject({ status: "processing", turn: { id: "B" } });
  });

  it("keeps a bounded number of turns", () => {
    const state = play(...Array.from({ length: 30 }, (_, n): [string, string] => ["UserPromptSubmit", `T${n}`]));
    expect(state.pastTurns).toHaveLength(8);
    expect(state.pastTurns!.at(-1)).toBe("T28");
  });

  it("reads the turn of Codex too", () => {
    const codex = (turn: string) => ({ turn_id: turn, prompt_id: undefined });
    expect(play(["UserPromptSubmit", "", codex("A")], ["UserPromptSubmit", "", codex("B")], ["Stop", "", codex("A")]).status).toBe("processing");
  });

  describe("a question that does not stop the agent", () => {
    const ask = { tool_name: "request_user_input_async", tool_input: { questions: [{ title: "Which\nfruit?", options: ["A"] }, { title: "Name?" }] } };

    it("is held by its turn while the agent goes on", () => {
      const state = play(["UserPromptSubmit", "A"], ["PreToolUse", "A", ask], ["PostToolUse", "A", ask], ["PreToolUse", "A"]);
      expect(state).toMatchObject({ status: "processing", turn: { id: "A", question: { text: "Which fruit?" } } });
      expect(Date.parse(state.turn!.question!.at)).not.toBeNaN();
      expect(state.notice).toBeUndefined();
    });

    it("is answered by a message during the turn, which keeps the start of the turn", () => {
      const asked = play(["UserPromptSubmit", "A"], ["PreToolUse", "A", ask]);
      const before = structuredClone(asked);
      const answered = processHookEvent(asked, "UserPromptSubmit", { prompt_id: "A" })!;
      expect(answered.turn).toEqual({ id: "A", startedAt: asked.turn!.startedAt });
      expect(asked).toEqual(before);
    });

    it("goes with its turn, and stays over a permission", () => {
      expect(play(["UserPromptSubmit", "A"], ["PreToolUse", "A", ask], ["Stop", "A"]).turn).toBeUndefined();
      expect(play(["UserPromptSubmit", "A"], ["PreToolUse", "A", ask], ["PermissionRequest", "A"], ["PostToolUse", "A"]).turn!.question).toBeDefined();
    });

    it("of a subagent is not one of the session", () => {
      expect(play(["UserPromptSubmit", "A"], ["PreToolUse", "A", { ...ask, agent_id: "s1" }]).turn!.question).toBeUndefined();
    });
  });

  it("goes on when the same turn calls a tool after its Stop, as a Stop hook can demand", () => {
    const state = play(["UserPromptSubmit", "A"], ["Stop", "A"], ["PreToolUse", "A"], ["PermissionRequest", "A"], ["PostToolUse", "A"]);
    expect(state).toMatchObject({ status: "processing", turn: { id: "A" } });
    expect(play(["UserPromptSubmit", "A"], ["Stop", "A"], ["PreToolUse", "A"], ["Stop", "A"]).status).toBe("idle");
  });

  it("does not go on after an interrupt: recorded from Claude 2.1.358, whose hooks ended after the Escape", () => {
    const [prompt, ...late] = readFileSync(new URL("./fixtures/prompt-hooks/claude-stopped.jsonl", import.meta.url), "utf-8").trim().split("\n").map((line: string) => JSON.parse(line));
    const state = processHookEvent(makeState({ status: "idle" }), prompt.hook_event_name, prompt)!;
    setStatus(state, "idle");
    state.idleReason = "interrupted";
    for (const event of [...late, ...late.toReversed()]) expect(processHookEvent(state, event.hook_event_name, event)).toBeNull();
    const next = processHookEvent(state, "UserPromptSubmit", { ...prompt, prompt_id: "next" })!;
    for (const event of late) expect(processHookEvent(next, event.hook_event_name, event)).toBeNull();
  });

  it("ends with the Stop of its own turn, also of one that no prompt opened", () => {
    expect(play(["UserPromptSubmit", "A"], ["UserPromptSubmit", "B"], ["Stop", "B"]).status).toBe("idle");
    expect(play(["UserPromptSubmit", "A"], ["Stop", "A"], ["PreToolUse", "C"], ["Stop", "C"]).status).toBe("idle");
    expect(play(["UserPromptSubmit", "A"], ["Stop", "C"]).status).toBe("idle");
  });

  it("keeps the last-event rule for an event with no turn, with a bad one, or of a subagent", () => {
    for (const extra of [{ prompt_id: undefined }, { prompt_id: "../A" }, { prompt_id: "A", agent_id: "s1" }]) {
      expect(play(["UserPromptSubmit", "A"], ["UserPromptSubmit", "B"], ["Stop", undefined, extra]).status).toBe("idle");
      expect(play(["UserPromptSubmit", "A"], ["Stop", "A"], ["PreToolUse", undefined, extra]).status).toBe("processing");
    }
  });

  it("opens no turn with an id that cannot be part of a file name", () => {
    for (const id of ["../A", "a.b", "", 7]) {
      expect(processHookEvent(makeState(), "UserPromptSubmit", { prompt_id: id as string })!.turn).toBeUndefined();
    }
  });

  it("dates a turn once: a queued prompt and a permission keep its start", () => {
    const first = play(["UserPromptSubmit", "A"]);
    first.turn!.startedAt = "2026-01-01T00:00:00.000Z";
    let state = first;
    for (const name of ["UserPromptSubmit", "PreToolUse", "PermissionRequest", "PostToolUse"]) {
      state = processHookEvent(state, name, { prompt_id: "A", tool_name: "Bash" })!;
    }
    expect(state.turn).toEqual(first.turn);
    expect(processHookEvent(state, "UserPromptSubmit", { prompt_id: "B" })!.turn!.startedAt).not.toBe(first.turn!.startedAt);
  });

  it("has no open turn while the session is idle or crashed, whoever wrote that", () => {
    for (const status of ["idle", "crashed"] as const) {
      const state = play(["UserPromptSubmit", "A"]);
      setStatus(state, status);
      expect(state.turn).toBeUndefined();
      expect(state.pastTurns).toEqual(["A"]);
    }
  });
});

describe("Provider idle notice — Stop final message tail", () => {
  const ORIGINAL_SESSIONS_DIR = process.env["YACO_AGENT_SESSIONS_DIR"];
  const ORIGINAL_HOME = process.env["HOME"];
  let dir: string;
  let home: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "yaco-idle-notice-"));
    home = join(dir, "home");
    process.env["YACO_AGENT_SESSIONS_DIR"] = dir;
    process.env["HOME"] = home;
  });
  afterEach(async () => {
    await settleRivals();
    if (ORIGINAL_SESSIONS_DIR === undefined) delete process.env["YACO_AGENT_SESSIONS_DIR"];
    else process.env["YACO_AGENT_SESSIONS_DIR"] = ORIGINAL_SESSIONS_DIR;
    if (ORIGINAL_HOME === undefined) delete process.env["HOME"];
    else process.env["HOME"] = ORIGINAL_HOME;
    rmSync(dir, { recursive: true, force: true });
  });

  /** Write a Claude transcript JSONL with a trailing end_turn assistant `final`. */
  function writeTranscript(finalText: string): string {
    const path = join(dir, "transcript.jsonl");
    const lines = [
      JSON.stringify({ type: "assistant", message: { stop_reason: null, content: [{ type: "text", text: "thinking out loud" }] } }),
      JSON.stringify({ type: "user", message: { content: [{ type: "text", text: "go on" }] } }),
      JSON.stringify({ type: "assistant", message: { stop_reason: "end_turn", content: [{ type: "text", text: finalText }] } }),
    ];
    writeFileSync(path, lines.join("\n") + "\n");
    return path;
  }

  /** Write a Codex rollout JSONL whose filename embeds the session id. */
  function writeCodexRollout(sessionId: string, finalText: string): string {
    const dayDir = join(home, ".codex", "sessions", "2026", "06", "22");
    mkdirSync(dayDir, { recursive: true });
    const path = join(dayDir, `rollout-${sessionId}.jsonl`);
    const lines = [
      JSON.stringify({ type: "event_msg", payload: { type: "agent_message", phase: "commentary", message: "working" } }),
      JSON.stringify({ type: "event_msg", payload: { type: "agent_message", phase: "final_answer", message: finalText } }),
    ];
    writeFileSync(path, lines.join("\n") + "\n");
    return path;
  }

  // The hook of Claude can run before the last answer is in the log.
  it.each(["claude", "codex"])("the notice of a Stop of %s is the answer that the hook brings, never one of the log", async (provider) => {
    const handle = "idle";
    const sessionId = "019e0000-0000-7000-8000-000000000001";
    const start = () => writeState(makeState({ handle, provider, status: "processing", sessionId }));
    const transcript_path = provider === "claude" ? writeTranscript("OLD answer") : writeCodexRollout(sessionId, "OLD answer");
    start();
    await runHookEventForSession(readState(handle)!, "Stop", { hook_event_name: "Stop", transcript_path, last_assistant_message: "All set." });
    expect(readState(handle)).toMatchObject({ status: "idle", notice: "All set." });
    for (const last_assistant_message of [undefined, null, " "]) {
      start();
      await runHookEventForSession(readState(handle)!, "Stop", { hook_event_name: "Stop", transcript_path, last_assistant_message });
      expect([readState(handle)?.status, readState(handle)?.notice]).toEqual(["idle", undefined]);
    }
  });

  it.each([
    ["keeps the answer", null, [undefined, "THE ANSWER"]],
    ["shows no answer of an older turn when the user stopped it", { type: "user", message: { content: "[Request interrupted by user]" } }, ["interrupted", undefined]],
    ["shows the error when it failed", { type: "assistant", isApiErrorMessage: true, error: "server_error", message: { content: [{ type: "text", text: "API Error: 500" }] } }, [undefined, "API Error: 500"]],
  ])("a `/compact` that starts before the end of its turn is written %s", async (_, end, expected) => {
    const handle = "compact-claude";
    writeState(makeState({ handle, provider: "claude", status: "processing" }));
    const transcript_path = writeTranscript("THE ANSWER");
    if (end) appendFileSync(transcript_path, JSON.stringify(end) + "\n");
    for (const event of ["PreCompact", "PostCompact"]) {
      await runHookEventForSession(readState(handle)!, event, { hook_event_name: event, transcript_path, trigger: "manual" } as never);
    }
    const { status, idleReason, notice } = readState(handle)!;
    expect(status).toBe("idle");
    expect([idleReason, notice]).toEqual(expected);
  });

  it.each([
    ["the error is in the log", true, "You've hit your weekly limit"],
    ["the error is not in the log yet", false, undefined],
  ])("StopFailure never shows the answer of an older turn: %s", async (_, isLogged, expected) => {
    const handle = "failed-claude";
    writeState(makeState({ handle, provider: "claude", status: "processing" }));
    const transcript_path = writeTranscript("OLD: every test passes.");
    if (isLogged) {
      appendFileSync(transcript_path, JSON.stringify({
        type: "assistant", isApiErrorMessage: true, error: "rate_limit",
        message: { stop_reason: "stop_sequence", content: [{ type: "text", text: "You've hit your weekly limit" }] },
      }) + "\n");
    }

    await runHookEventForSession(readState(handle)!, "StopFailure", { hook_event_name: "StopFailure", transcript_path });

    expect([readState(handle)?.status, readState(handle)?.notice]).toEqual(["idle", expected]);
  });

  it("StopFailure does not show the error of an older turn", async () => {
    const handle = "failed-twice";
    writeState(makeState({ handle, provider: "claude", status: "processing" }));
    const transcript_path = join(dir, "twice.jsonl");
    writeFileSync(transcript_path, [
      { type: "assistant", isApiErrorMessage: true, message: { content: [{ type: "text", text: "OLD error" }] } },
      { type: "user", message: { content: "again" } },
    ].map((record) => JSON.stringify(record)).join("\n") + "\n");

    await runHookEventForSession(readState(handle)!, "StopFailure", { hook_event_name: "StopFailure", transcript_path });

    expect([readState(handle)?.status, readState(handle)?.notice]).toEqual(["idle", undefined]);
  });

  it.each([
    ["rate_limit", "You've hit your weekly limit", "limit"],
    ["rate_limit", "API Error: Server is temporarily limiting requests (not your usage limit)", undefined],
    ["server_error", "API Error: 500", undefined],
  ])("StopFailure keeps the reason of the provider: %s, %s", async (error, text, idleReason) => {
    const handle = "stopped";
    writeState(makeState({ handle, provider: "claude", status: "processing" }));

    await runHookEventForSession(readState(handle)!, "StopFailure", {
      hook_event_name: "StopFailure", error, last_assistant_message: text, transcript_path: join(dir, "not-written-yet.jsonl"),
    });

    expect(readState(handle)).toMatchObject({ status: "idle", notice: text });
    expect(readState(handle)?.idleReason).toBe(idleReason);
    await runHookEventForSession(readState(handle)!, "UserPromptSubmit", { hook_event_name: "UserPromptSubmit" });
    expect(readState(handle)?.idleReason).toBeUndefined();
  });

  const LIMITED = { status: "idle", idleReason: "limit", notice: "resets 4pm", statusEnteredAt: "2026-01-01T00:00:00.000Z" } as const;

  it("a turn that ends well after a limit is a new end, also without an event at its start", () => {
    const next = applyHookEvent(makeState(LIMITED), "Stop", "", true)!;
    expect([next.status, next.idleReason, next.notice]).toEqual(["idle", undefined, undefined]);
    expect(next.statusEnteredAt).not.toBe(LIMITED.statusEnteredAt);
  });

  it("another thread does not keep the limit of the one before, and makes no news", () => {
    const next = applyHookEvent(makeState(LIMITED), "SessionStart", "another-thread", true)!;
    expect([next.idleReason, next.notice]).toEqual(["interrupted", undefined]);
  });

  it.each([{ prompt_id: "A" }, { turn_id: "own-turn" }])("the end of a tool of a subagent does not start an idle session, but its next call does: %o", async (turn) => {
    const handle = "idle-parent";
    writeState(makeState({ handle, status: "idle", idleReason: "interrupted", pastTurns: ["A"] }));
    const send = async (hook_event_name: string) => {
      await runHookEventForSession(readState(handle)!, hook_event_name, { hook_event_name, ...turn, agent_id: "s1", tool_name: "Bash", tool_use_id: "t" });
      return readState(handle)!.status;
    };
    expect(await send("PostToolUse")).toBe("idle");
    expect(await send("PostToolUseFailure")).toBe("idle");
    expect(await send("PreToolUse")).toBe("processing");
  });

  it("the end of an allowed tool of a subagent closes its request, also behind an open plan of Codex", async () => {
    const handle = "plan";
    writeState(makeState({ handle, provider: "codex", status: "blocked", blockReason: "permission" }));
    const { createdAt } = readState(handle)!;
    applyPromptEvent(handle, createdAt, { event: "Stop", tool: CODEX_PLAN, input: { plan: "1. Go" }, toolUseId: "p" });
    const tool = { agent_id: "s1", agent_type: "worker", tool_name: "Bash", tool_use_id: "t", tool_input: { command: "echo x" } };
    const open = () => readOpenPromptsSync(handle, createdAt).open.map((record) => record.tool);
    for (const event of ["PreToolUse", "PermissionRequest"]) await runHookEventForSession(readState(handle)!, event, { hook_event_name: event, ...tool });
    expect(open()).toEqual([CODEX_PLAN, "Bash"]);
    await runHookEventForSession(readState(handle)!, "PostToolUse", { hook_event_name: "PostToolUse", ...tool });
    expect(open()).toEqual([CODEX_PLAN]);
  });

  it("a closing message that is no text does not hold the Stop up", async () => {
    writeState(makeState({ handle: "odd", status: "processing" }));
    await runHookEventForSession(readState("odd")!, "Stop", { hook_event_name: "Stop", last_assistant_message: [{ text: "x" }] as never });
    expect([readState("odd")!.status, readState("odd")!.notice]).toEqual(["idle", undefined]);
  });

  it("StopFailure of a subagent keeps its parent at work", async () => {
    const handle = "parent-works";
    writeState(makeState({ handle, provider: "claude", status: "processing" }));

    await runHookEventForSession(readState(handle)!, "StopFailure", {
      hook_event_name: "StopFailure", agent_id: "a30acc265bd1e1f0b", agent_type: "general-purpose", transcript_path: writeTranscript("OLD"),
    });

    expect(readState(handle)?.status).toBe("processing");
  });

  it("a stale Stop that backs off in the debounce writes NO notice", async () => {
    const handle = "idle-stale";
    writeState(makeState({ handle, provider: "claude", status: "processing", sessionId: "turn-N" }));
    const transcript_path = writeTranscript("This must not be captured.");
    // A fresher event lands mid-debounce → the Stop backs off without writing.
    const rival = await armRivalWrite(
      handle,
      makeState({ handle, provider: "claude", status: "processing", sessionId: "turn-N+1" }),
    );

    rival.fire();
    await runHookEventForSession(readState(handle)!, "Stop", { hook_event_name: "Stop", transcript_path });
    await rival.confirmLandedInWindow();

    const after = readState(handle);
    expect(after?.status).toBe("processing");
    expect(after?.notice).toBeUndefined();
  });

  it("boot SessionStart → idle carries no transcript → no notice", async () => {
    const handle = "idle-boot";
    writeState(makeState({ handle, provider: "claude", status: "starting" }));

    await runHookEventForSession(readState(handle)!, "SessionStart", { hook_event_name: "SessionStart", session_id: "boot" });

    const after = readState(handle);
    expect(after?.status).toBe("idle");
    expect(after?.notice).toBeUndefined();
  });
});
