/** The writers of a session state share one lock, and none writes to a later session that
 *  took the name, or over a newer status. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kill } from "../../../src/commands/agent/kill.ts";
import { rename } from "../../../src/commands/agent/rename.ts";
import { sendExclusive } from "../../../src/commands/agent/send.ts";
import { runHookEventForSession } from "../../../src/lib/core/agent/hook-event.ts";
import { applyPromptEvent, readOpenPromptsSync } from "../../../src/lib/core/agent/prompt-store.ts";
import { deleteSession, readState, renameState, updateState, withStateLock, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";
import { readStates } from "../../../src/lib/core/agent/session-state.ts";
import { acquireLock } from "../../../src/lib/core/task/lock.ts";

const m = vi.hoisted(() => ({ alive: true as boolean | null, killed: [] as string[], onSend: () => {}, afterLook: () => {}, afterUnlock: () => {}, panePid: () => null as number | null }));
vi.mock("../../../src/lib/core/task/lock.ts", async (original) => {
  const real = await original<typeof import("../../../src/lib/core/task/lock.ts")>();
  return { ...real, withLockSync: (...args: Parameters<typeof real.withLockSync>) => { const value = real.withLockSync(...args); m.afterUnlock(); return value; } };
});
vi.mock("../../../src/lib/core/agent/providers/input-box.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/providers/input-box.ts")>()),
  inputBoxOpen: () => true,
  hasTypedInput: () => false,
  closePopup: (text: string) => { m.afterLook(); return text; }, // Between the look and the hint.
}));
vi.mock("../../../src/lib/core/agent/tmux.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/tmux.ts")>()),
  checkSessionAlive: () => m.alive,
  hasSession: () => m.alive === true,
  killSession: (handle: string) => { m.killed.push(handle); },
  getPanePid: () => m.panePid(),
  renameSession: () => {},
  captureScreen: () => "",
  sendKeys: () => m.onSend(),
}));

const STATE: SessionState = {
  handle: "worker", provider: "claude", sessionPath: "/tmp/writers", pid: 0, sessionId: "s", status: "processing",
  createdAt: "2026-12-23T00:00:00.000Z", statusEnteredAt: "2026-12-23T00:00:00.000Z",
};
const LATER = { ...STATE, createdAt: "2026-12-24T00:00:00.000Z" };
const ENV = { ...process.env };
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-writers-"));
  // The last two: the tests can run in the terminal of an agent.
  for (const key of ["YACO_AGENT_SESSIONS_DIR", "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID"]) delete process.env[key];
  process.env["YACO_HOME"] = dir;
  Object.assign(m, { alive: true, killed: [], onSend: () => {}, afterLook: () => {}, afterUnlock: () => {}, panePid: () => null });
  writeState(STATE);
});
afterEach(() => {
  process.env = { ...ENV };
  rmSync(dir, { recursive: true, force: true });
});
const ask = () => {
  applyPromptEvent("worker", STATE.createdAt, { event: "PreToolUse", tool: "AskUserQuestion", input: { questions: [] }, toolUseId: "1" });
  writeState({ ...STATE, status: "blocked", blockReason: "question" });
};

describe("the state lock", () => {
  it("an update waits for it, and writes nothing without it", () => {
    withStateLock("worker", () => {
      expect(() => updateState(STATE, (state) => ({ ...state, status: "idle" }))).toThrow(expect.objectContaining({ code: "LOCK" }));
    });
    expect(readState("worker")?.status).toBe("processing");
  });

  it("an update does not reach a later session", () => {
    writeState(LATER);
    expect(updateState(STATE, (state) => ({ ...state, status: "idle" }))).toBeNull();
    expect(readState("worker")).toEqual(LATER);
  });

  it("a cleanup keeps a crash, a later session, and one that is just starting", () => {
    const young = { ...STATE, createdAt: new Date().toISOString() };
    for (const kept of [{ ...STATE, status: "crashed" as const }, young]) {
      writeState(kept);
      deleteSession(kept, { cleanup: true });
      expect(readState("worker")).toEqual(kept);
      deleteSession(LATER);
      expect(readState("worker")).toEqual(kept);
      deleteSession(kept);
      expect(readState("worker")).toBeNull();
    }
    writeState(STATE);
    deleteSession(STATE, { cleanup: true });
    expect(readState("worker")).toBeNull();
  });
});

describe("a hook", () => {
  it("does not bring back an agent that crashed", async () => {
    writeState({ ...STATE, status: "crashed" });
    await runHookEventForSession(readState("worker")!, "PreToolUse", { tool_name: "Bash" });
    expect(readState("worker")?.status).toBe("crashed");
  });

  it("follows a rename, before its first read and while it waits", async () => {
    renameState("worker", "other", { ...STATE });
    writeState(LATER); // Another session has the old name already.
    const twin = { ...STATE, handle: "alpha" }; // Started in the same millisecond.
    writeState(twin);
    await runHookEventForSession(STATE, "Stop", {});
    expect(readState("other")?.status).toBe("idle");
    expect(readState("worker")).toEqual(LATER);
    expect(readState("alpha")).toEqual(twin);

    writeState({ ...STATE, handle: "other" });
    const waiting = runHookEventForSession(readState("other")!, "StopFailure", {}); // It has read the state.
    renameState("other", "third", readState("other")!);
    await waiting;
    expect(readState("third")?.status).toBe("idle");
  });

  it("a Stop counts from the state at its start, not from the one that named the session", async () => {
    writeState({ ...STATE, notice: "written meanwhile" });
    await runHookEventForSession(STATE, "Stop", {});
    expect(readState("worker")?.status).toBe("idle");
  });

  it("a Stop that waits does not delete the question of the next turn, also behind a subagent", async () => {
    for (const event of ["PreToolUse", "PermissionRequest"] as const) {
      await runHookEventForSession(STATE, event, { tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "0", agent_id: "a1" });
    }
    const stop = runHookEventForSession(STATE, "StopFailure", {}); // It has read the state.
    applyPromptEvent("worker", STATE.createdAt, { event: "PreToolUse", tool: "AskUserQuestion", input: { questions: [] }, toolUseId: "1" });
    await stop;
    expect(readOpenPromptsSync("worker", STATE.createdAt).open.map((record) => record.toolUseId)).toEqual(["0", "1"]);
  });

  it("the late end of the last call does not stop a Stop", async () => {
    const call = { tool: "Bash", input: { command: "ls" }, toolUseId: "1" };
    applyPromptEvent("worker", STATE.createdAt, { event: "PreToolUse", ...call });
    const stop = runHookEventForSession(STATE, "StopFailure", {});
    applyPromptEvent("worker", STATE.createdAt, { event: "PostToolUse", ...call });
    await stop;
    expect(readState("worker")?.status).toBe("idle");
  });

  it("runs once, also when a rename comes right after it", async () => {
    for (const event of ["PreToolUse", "PermissionRequest"] as const) {
      await runHookEventForSession(STATE, event, { tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "0", agent_id: "a1" });
    }
    m.afterUnlock = () => { m.afterUnlock = () => {}; renameState("worker", "other", readState("worker")!); };
    await runHookEventForSession(STATE, "PreToolUse", { tool_name: "AskUserQuestion", tool_input: { questions: [] }, tool_use_id: "1" });
    const records = readOpenPromptsSync("other", STATE.createdAt).open;
    expect(records.map((record) => record.toolUseId).sort()).toEqual(["0", "1"]);
  });

  it("the end of a subagent keeps the prompt of its own", async () => {
    for (const event of ["PreToolUse", "PermissionRequest"] as const) {
      applyPromptEvent("worker", STATE.createdAt, { event, tool: "Bash", input: { command: "ls" }, agentId: "a1" });
    }
    applyPromptEvent("worker", STATE.createdAt, { event: "Stop", agentId: "a1" });
    expect(readOpenPromptsSync("worker", STATE.createdAt).open).toHaveLength(1);
  });

  it("a prompt of an earlier session does not turn the next one of that agent into a marker", () => {
    ask();
    applyPromptEvent("worker", LATER.createdAt, { event: "PreToolUse", tool: "AskUserQuestion", input: { questions: [] }, toolUseId: "2" });
    const [record] = readOpenPromptsSync("worker", LATER.createdAt).open;
    expect(record).toMatchObject({ toolUseId: "2" });
    expect(record).not.toHaveProperty("terminalOnly");
  });
});

describe("a rename", () => {
  it("at any moment of a read of all sessions does not hide the session", () => {
    const { env } = process;
    for (let at = 1; at <= 6; at++) {
      writeState(STATE);
      let reads = 0;
      // Each path is built from this variable, so its reads are the steps of the reader.
      process.env = new Proxy(env, {
        get: (target, key) => {
          if (key === "YACO_HOME" && ++reads === at) { process.env = env; renameState("worker", "other", { ...STATE }); }
          return Reflect.get(target, key);
        },
      });
      const handles = readStates().map(({ handle }) => handle);
      process.env = env;
      expect(handles, `at step ${at}`).toEqual([expect.stringMatching(/^(worker|other)$/)]);
      for (const name of ["worker.json", "other.json", ".renamed-worker"]) rmSync(join(dir, "sessions", name), { force: true });
    }
  });
});

describe("a plain send", () => {
  it("does not write its hint over the status of a hook that came after the look", async () => {
    writeState({ ...STATE, status: "idle" });
    const blocked = { ...STATE, status: "blocked" as const, blockReason: "permission" as const, statusEnteredAt: "2026-12-23T00:00:05.000Z" };
    m.afterLook = () => writeState(blocked);
    await sendExclusive("worker", "one");
    expect(readState("worker")).toEqual(blocked);
  });


  it("to a question leaves the status to the hook while the record is open", async () => {
    ask();
    await sendExclusive("worker", "one");
    expect(readState("worker")?.status).toBe("blocked");
  });
});

describe("a session that changes while a command waits for the send lock", () => {
  it("kill leaves a later session", async () => {
    const lock = await acquireLock(join(dir, "sessions", ".send-worker"));
    // The kill is synchronous: the other session comes in with the release of the lock.
    const { release } = lock;
    const now = Date.now;
    let polled = false;
    vi.spyOn(Date, "now").mockImplementation(() => {
      if (!polled && new Error().stack!.includes("lockAttempts")) {
        polled = true;
        queueRelease();
      }
      return now();
    });
    const queueRelease = () => { writeState(LATER); release(); };
    expect(() => kill("worker")).toThrow(expect.objectContaining({ code: "CONFLICT" }));
    vi.restoreAllMocks();
    expect(m.killed).toEqual([]);
    expect(readState("worker")).toEqual(LATER);
  });

  it("kill ends no tmux session without a state: it is of the user", () => {
    rmSync(join(dir, "sessions", "worker.json"));
    expect(() => kill("worker")).toThrow(expect.objectContaining({ code: "CONFLICT" }));
    expect(m.killed).toEqual([]);
  });

  it("a rename with an uncertain tmux moves nothing", async () => {
    m.alive = null;
    await expect(rename("worker", "other")).rejects.toThrow("nothing was renamed");
    expect(readState("worker")).toEqual(STATE);
    expect(readState("other")).toBeNull();
  });
});

describe("kill of a session whose wrapper is older than the installed one", () => {
  const wrapper = () => join(dir, "agent-wrapper.sh");
  const installWrapper = (at: string) => {
    writeFileSync(wrapper(), "");
    utimesSync(wrapper(), new Date(at), new Date(at));
  };
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

  it("ends after the wrapper, which deletes the state of the name until then", () => {
    installWrapper(LATER.createdAt);
    const file = join(dir, "sessions", "worker.json");
    expect(existsSync(file)).toBe(true);
    // An orphan, so that no zombie of this process looks alive.
    const pid = Number(execFileSync("sh", ["-c", '(sleep 0.4; rm -f "$1") >/dev/null 2>&1 & echo $!', "sh", file], { encoding: "utf-8" }));
    m.panePid = () => pid;
    kill("worker");
    writeState(LATER);
    while (alive(pid)) execFileSync("sleep", ["0.02"]);
    expect(readState("worker")?.createdAt).toBe(LATER.createdAt);
  });

  it("does not look for the process of a wrapper that knows its own state", () => {
    installWrapper("2026-12-22T00:00:00.000Z");
    m.panePid = () => { throw new Error("looked"); };
    kill("worker");
    expect(m.killed).toEqual(["worker"]);
  });
});
