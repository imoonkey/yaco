/** Which session does a provider hook belong to?
 *
 *  The provider hook configs are installed globally (`~/.claude/settings.json`,
 *  `~/.codex/hooks.json`), so `yaco agent hook-event` runs for EVERY Claude /
 *  Codex process on the machine — including ones yaco never started and that
 *  are not inside tmux at all. Those invocations carry a foreign `session_id`
 *  and a foreign `transcript_path`, and the handler must recognise that they
 *  belong to no live session and write nothing.
 *
 *  The failure this pins: asking tmux for "the current session" with no target
 *  still yields an answer when the caller is outside tmux — the server's
 *  most-recently-active session, i.e. an arbitrary live agent. Applying a
 *  foreign event there rewrites that agent's `status` and `notice` (a
 *  completion notice attributed to the wrong session) and, on `SessionStart`,
 *  its `sessionId` — which re-points every sessionId-keyed read (`agent
 *  messages`, `output-cursor`, `agent wait`, `send --wait`) at a foreign
 *  provider log.
 *
 *  A `tmux` shim stands in for the server so the resolution is exact and needs
 *  no real one: with `-t <pane>` it answers for that pane, without a target it
 *  answers with the ambient session, exactly as tmux does.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { runHookEvent, runHookEventForSession } from "../src/lib/core/agent/hook-event.ts";
import type { SessionState } from "../src/lib/core/agent/model.ts";

/** Three concurrently live agents; the ambient answer is the third. */
const HANDLES = ["victim-a", "victim-b", "victim-c"] as const;
const AMBIENT = "victim-c";
const OWN_PANE = "%42";
const FOREIGN_ID = "foreign-unmanaged-session";
const FOREIGN_FINAL = "SECRET FROM THE UNMANAGED SESSION";

/** A pid no ancestor walk can reach, so the fixtures are identifiable only by
 *  the pane / session-id routes under test. */
const UNREACHABLE_PID = 0x7ffffff0;

let root: string;
let savedEnv: Record<string, string | undefined>;

function statePathOf(handle: string): string {
  return join(root, "sessions", `${handle}.json`);
}

function stateOf(handle: string): SessionState {
  return JSON.parse(readFileSync(statePathOf(handle), "utf-8")) as SessionState;
}

function setFixtureStatus(handle: string, status: SessionState["status"]): void {
  writeFileSync(statePathOf(handle), JSON.stringify({ ...stateOf(handle), status }));
}

/** tmux, reduced to the two answers this path depends on. `display-message -t
 *  <pane>` resolves that pane's session; with no target it resolves the
 *  ambient one — which is what a caller outside tmux gets. */
function writeTmuxShim(dir: string): void {
  const path = join(dir, "tmux");
  writeFileSync(
    path,
    [
      "#!/bin/bash",
      'if [ "$1" = "has-session" ]; then exit 0; fi',
      'if [ "$1" != "display-message" ]; then exit 0; fi',
      'pane=""; prev=""',
      'for a in "$@"; do if [ "$prev" = "-t" ]; then pane="$a"; fi; prev="$a"; done',
      `if [ "$pane" = "${OWN_PANE}" ]; then echo "${HANDLES[1]}:6"; exit 0; fi`,
      'if [ -n "$pane" ]; then exit 1; fi',
      `echo "${AMBIENT}:1"`,
    ].join("\n") + "\n",
  );
  chmodSync(path, 0o755);
}

/** ps, reduced to this process and its ancestors. Like the real one, it cuts a
 *  line at 80 columns unless `-ww` asks for all of it. The runner's real ones must
 *  not count: it can itself run inside a Codex daemon. */
function writePsShim(dir: string, parentArgs: string, outerArgs = "bash"): void {
  vi.spyOn(process, "platform", "get").mockReturnValue("darwin"); // Linux reads /proc.
  const path = join(dir, "ps");
  writeFileSync(path, [
    "#!/bin/bash",
    'width=80; [[ " $* " == *" -ww "* ]] && width=10000',
    `printf '%s\\n' "${process.pid} 7 node hook" "7 6 ${parentArgs}" "6 1 ${outerArgs}" | cut -c1-$width`,
  ].join("\n") + "\n");
  chmodSync(path, 0o755);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yaco-hook-identity-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  mkdirSync(join(root, "sessions"));
  writeTmuxShim(bin);
  writePsShim(bin, "claude");

  for (const handle of HANDLES) {
    writeFileSync(
      join(root, "sessions", `${handle}.json`),
      JSON.stringify({
        handle,
        provider: "claude",
        sessionPath: root,
        pid: UNREACHABLE_PID,
        sessionId: `own-${handle}`,
        status: "processing",
        createdAt: "2026-08-11T00:00:00.000Z",
        statusEnteredAt: "2026-08-11T00:00:00.000Z",
      } satisfies SessionState),
    );
  }

  const transcript = join(root, "foreign.jsonl");
  writeFileSync(
    transcript,
    JSON.stringify({
      type: "assistant",
      message: { stop_reason: "end_turn", content: [{ type: "text", text: FOREIGN_FINAL }] },
    }) + "\n",
  );

  savedEnv = {
    PATH: process.env["PATH"],
    TMUX: process.env["TMUX"],
    TMUX_PANE: process.env["TMUX_PANE"],
    YACO_AGENT_SESSIONS_DIR: process.env["YACO_AGENT_SESSIONS_DIR"],
  };
  process.env["PATH"] = `${bin}:${process.env["PATH"] ?? ""}`;
  process.env["YACO_AGENT_SESSIONS_DIR"] = join(root, "sessions");
  delete process.env["TMUX"];
  delete process.env["TMUX_PANE"];
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const foreignStop = () =>
  runHookEvent("Stop", { session_id: FOREIGN_ID, transcript_path: join(root, "foreign.jsonl") });

describe("hook-event session identity", () => {
  it("ignores a Stop from a provider process that is not a live agent", async () => {
    await foreignStop();

    for (const handle of HANDLES) {
      const state = stateOf(handle);
      expect(state.status).toBe("processing");
      expect(state.notice).toBeUndefined();
    }
  });

  it("ignores a SessionStart from a provider process that is not a live agent", async () => {
    // SessionStart rewrites `sessionId` unconditionally, but only on a session
    // that is not mid-turn — so an idle agent is the one a foreign SessionStart
    // can re-point at a foreign provider log.
    for (const handle of HANDLES) setFixtureStatus(handle, "idle");

    await runHookEvent("SessionStart", { session_id: FOREIGN_ID });

    for (const handle of HANDLES) {
      expect(stateOf(handle).sessionId).toBe(`own-${handle}`);
    }
  });

  it("ignores a Stop of another thread in the pane of a live agent", async () => {
    process.env["TMUX_PANE"] = OWN_PANE;
    await foreignStop();

    for (const handle of HANDLES) expect(stateOf(handle).status).toBe("processing");
  });

  it("applies an event to the owner of its session id, not to the pane", async () => {
    process.env["TMUX_PANE"] = OWN_PANE;
    const untouched = readFileSync(statePathOf(HANDLES[1]), "utf-8");
    await runHookEvent("PermissionRequest", { session_id: `own-${HANDLES[0]}`, tool_name: "Bash" });

    expect(stateOf(HANDLES[0])).toMatchObject({ status: "blocked", blockReason: "permission" });
    expect(readFileSync(statePathOf(HANDLES[1]), "utf-8")).toBe(untouched);
  });

  it.each(["claude", "codex"])("follows a new %s session id in the same pane", async (provider) => {
    process.env["TMUX_PANE"] = OWN_PANE;
    writeFileSync(
      statePathOf(HANDLES[1]),
      JSON.stringify({ ...stateOf(HANDLES[1]), provider, status: "idle" }),
    );

    await runHookEvent("SessionStart", { session_id: "after-clear" });
    await runHookEvent("UserPromptSubmit", { session_id: "after-clear" });

    expect(stateOf(HANDLES[1])).toMatchObject({ sessionId: "after-clear", status: "processing" });
  });

  it("ignores an unowned hook of a shared daemon that inherited a live pane", async () => {
    process.env["TMUX_PANE"] = OWN_PANE;
    writePsShim(join(root, "bin"), `/opt/${"long-path/".repeat(10)}codex app-server --managed-daemon`);
    setFixtureStatus(HANDLES[1], "idle");
    const before = HANDLES.map((handle) => readFileSync(statePathOf(handle), "utf-8"));

    await runHookEvent("SessionStart", { session_id: FOREIGN_ID });
    await runHookEvent("PermissionRequest", { session_id: FOREIGN_ID, tool_name: "Bash" });

    expect(HANDLES.map((handle) => readFileSync(statePathOf(handle), "utf-8"))).toEqual(before);
  });

  it("ignores a hook whose pane belongs to no live agent", async () => {
    process.env["TMUX_PANE"] = "%99";
    await foreignStop();

    for (const handle of HANDLES) {
      expect(stateOf(handle).status).toBe("processing");
    }
  });

  describe("threads of one Codex process", () => {
    const [, HANDLE] = HANDLES;
    const MAIN = `own-${HANDLE}`;
    const send = (event: string, session_id: string, transcript_path: string | null, more: object = {}) =>
      runHookEvent(event, { hook_event_name: event, session_id, transcript_path, ...more });
    const log = (name: string, header: object) => {
      const path = join(root, name);
      writeFileSync(path, `${JSON.stringify({ type: "session_meta", payload: header })}\n`);
      return path;
    };
    const thread = (id: string) => log(`${id}.jsonl`, { id, thread_source: "user" });
    /** All that a thread sends in a turn with one tool. */
    const turn = async (id: string, path: string | null, source: string) => {
      await send("SessionStart", id, path, { source });
      await send("UserPromptSubmit", id, path, { turn_id: `turn-${id}` });
      for (const event of ["PreToolUse", "PostToolUse"]) {
        await send(event, id, path, { turn_id: `turn-${id}`, tool_name: "Bash", tool_use_id: "call-1", tool_input: { command: "ls" } });
      }
      await send("Stop", id, path, { turn_id: `turn-${id}` });
      await send("SessionEnd", id, path);
    };
    const setState = (change: Partial<SessionState>) =>
      writeFileSync(statePathOf(HANDLE), JSON.stringify({ ...stateOf(HANDLE), provider: "codex", ...change }));
    const raw = () => readFileSync(statePathOf(HANDLE), "utf-8");

    beforeEach(() => {
      process.env["TMUX_PANE"] = OWN_PANE;
      writePsShim(join(root, "bin"), "codex --no-daemon");
      setState({});
    });

    const STATES: Partial<SessionState>[] = [
      { status: "processing" }, { status: "idle" }, { status: "blocked", blockReason: "permission" },
      { status: "starting", sessionId: "pending:awaiting-first-prompt" },
    ];

    it.each(STATES)("the memory job changes nothing: %o", async (state) => {
      setState(state);
      const before = raw();
      await turn("memory-job", null, "startup");
      expect(raw()).toBe(before);
    });

    it.each(STATES.slice(0, 3))("a side chat changes nothing: %o", async (state) => {
      setState(state);
      const before = raw();
      await turn("side", log("side.jsonl", { id: "side", attached_thread: true, thread_source: "tui_side_chat" }), "fork");
      expect(raw()).toBe(before);
    });

    it.each(["codex", "claude"])("an agent that a %s runs changes nothing", async (agent) => {
      writePsShim(join(root, "bin"), "codex exec do it", agent);
      const before = raw();
      await turn("nested", thread("nested"), "startup");
      expect(raw()).toBe(before);
    });

    it("an agent that left the pane changes nothing", async () => {
      writeFileSync(join(root, "bin", "ps"), `#!/bin/bash\nprintf '%s\\n' "${process.pid} 7 node hook" "7 1 codex exec do it"\n`);
      const before = raw();
      await turn("detached", thread("detached"), "startup");
      expect(raw()).toBe(before);
    });

    it.each(["startup", "clear", "resume", "fork"])("follows a thread that the user opens: %s", async (source) => {
      for (const state of STATES) {
        setState({ sessionId: MAIN, blockReason: undefined, ...state });
        await send("SessionStart", "next", thread("next"), { source });
        expect(stateOf(HANDLE).sessionId).toBe("next");
      }
    });

    it("drops what the old thread still sends", async () => {
      await send("SessionStart", "next", thread("next"), { source: "startup" });
      const before = raw();
      await send("Stop", MAIN, thread(MAIN));
      expect(raw()).toBe(before);
    });

    it("drops an event that began before the user changed the thread", async () => {
      setState({ status: "idle" });
      const matched = stateOf(HANDLE);
      setState({ sessionId: "next" });
      const before = raw();
      await runHookEventForSession(matched, "PostToolUse", { session_id: MAIN, tool_name: "Bash" });
      expect(raw()).toBe(before);
    });

    it("goes back to the thread of the user at its next prompt", async () => {
      setState({ sessionId: "memory-job" });
      await send("UserPromptSubmit", MAIN, thread(MAIN), { turn_id: "turn-2" });
      expect(stateOf(HANDLE)).toMatchObject({ sessionId: MAIN, status: "processing", turn: { id: "turn-2" } });
    });
  });
});
