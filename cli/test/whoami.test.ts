import { describe, expect, it } from "vitest";
import {
  callingAgent,
  resolveWhoamiMatch,
} from "../src/lib/core/agent/whoami.ts";
import type { ProcessArgs } from "../src/lib/core/agent/processes.ts";
import type { SessionState } from "../src/lib/core/agent/model.ts";

function makeState(overrides: Partial<SessionState> = {}): SessionState {
  return {
    handle: "codex-live",
    provider: "codex",
    sessionPath: "/tmp/project",
    pid: 100,
    sessionId: "codex-session",
    status: "processing",
    createdAt: "2026-06-05T00:00:00.000Z",
    ...overrides,
  };
}

describe("resolveWhoamiMatch", () => {
  it("resolves the current yaco handle from TMUX_PANE", () => {
    const match = resolveWhoamiMatch({
      env: { TMUX_PANE: "%1" },
      states: [
        makeState({ handle: "claude-live", provider: "claude", sessionId: "claude-session" }),
      ],
      processes: [],
      readPane: () => ({ handle: "claude-live", pid: 100 }),
    });

    expect(match).toEqual({ handle: "claude-live", source: "tmux-pane" });
  });

  it("falls back to provider session id when TMUX_PANE is unavailable", () => {
    const match = resolveWhoamiMatch({
      env: { CODEX_THREAD_ID: "codex-session" },
      processes: [],
      states: [makeState()],
      readPane: () => null,
    });

    expect(match).toEqual({ handle: "codex-live", source: "session-id" });
  });

  it("supports Claude's official session id environment name", () => {
    const match = resolveWhoamiMatch({
      env: { CLAUDE_CODE_SESSION_ID: "claude-session" },
      processes: [],
      states: [
        makeState({ handle: "claude-live", provider: "claude", sessionId: "claude-session" }),
      ],
      readPane: () => null,
    });

    expect(match).toEqual({ handle: "claude-live", source: "session-id" });
  });

  it("does not rely on unverified Claude session id environment names", () => {
    const match = resolveWhoamiMatch({
      env: { CLAUDE_SESSION_ID: "claude-session" },
      processes: [],
      states: [
        makeState({ handle: "claude-live", provider: "claude", sessionId: "claude-session" }),
      ],
      readPane: () => null,
    });

    expect(match).toBeNull();
  });

  it("falls back to the nearest ancestor agent pid", () => {
    const processes: ProcessArgs[] = [
      { pid: 10, ppid: 1 },
      { pid: 100, ppid: 10 },
      { pid: 200, ppid: 100 },
      { pid: 300, ppid: 200 },
    ];

    const match = resolveWhoamiMatch({
      env: {},
      currentPid: 300,
      processes,
      states: [
        makeState({ handle: "outer", pid: 10 }),
        makeState({ handle: "nearest-agent", pid: 100 }),
      ],
      readPane: () => null,
    });

    expect(match).toEqual({ handle: "nearest-agent", source: "ancestor-pid" });
  });

  describe("a hook payload names its session", () => {
    const inPaneOf = (handle: string) => ({
      env: { TMUX_PANE: "%1" },
      currentPid: 300,
      readPane: () => ({ handle, pid: 100 }),
    });
    // The daemon is a descendant of the session that started it.
    const daemonOf = (pid: number, args: string): ProcessArgs[] => [
      { pid, ppid: 1, args: "/opt/codex -c features.hooks=true --yolo" },
      { pid: 200, ppid: pid, args },
      { pid: 300, ppid: 200, args: "node /opt/yaco agent hook-event Stop" },
    ];
    const DAEMON = "/opt/codex/bin/codex app-server --listen unix:// --managed-daemon";
    const starter = makeState({ handle: "starter", pid: 100, sessionId: "starter-id" });
    const other = makeState({ handle: "other", pid: 101, sessionId: "other-id" });

    it("prefers the owner of the id to the pane", () => {
      const match = resolveWhoamiMatch({
        ...inPaneOf("starter"),
        hookSessionId: "other-id",
        processes: daemonOf(100, DAEMON),
        states: [starter, other],
      });
      expect(match).toEqual({ handle: "other", source: "session-id" });
    });

    it.each([DAEMON, "node /opt/bin/codex app-server", "/home/x/Codex Home/bin/codex app-server --managed-daemon"])("drops an unowned id under %s", (args) => {
      const match = resolveWhoamiMatch({
        ...inPaneOf("starter"),
        // The daemon also keeps the thread id of the shell that started it.
        env: { TMUX_PANE: "%1", CODEX_THREAD_ID: "starter-id" },
        hookSessionId: "unowned-id",
        processes: daemonOf(100, args),
        states: [starter, other],
      });
      expect(match).toBeNull();
    });

    it("takes the thread id under a daemon, not the id of the Claude session that started it", () => {
      const env = { CLAUDE_CODE_SESSION_ID: "starter-id", CODEX_THREAD_ID: "other-id" };
      const options = { currentPid: 300, processes: daemonOf(100, DAEMON), states: [starter, other] };
      expect(resolveWhoamiMatch({ ...options, env })).toEqual({ handle: "other", source: "session-id" });
      expect(resolveWhoamiMatch({ ...options, env: { ...env, CODEX_THREAD_ID: "unowned-id" } })).toBeNull();
    });

    it("is the process of an agent, also with no id, and a shell of a person is not", () => {
      const shell = [{ pid: 300, ppid: 1, args: "bash" }];
      const call = (env: Record<string, string>, processes: ProcessArgs[]) => callingAgent({ env, processes, currentPid: 300, states: [other] });
      expect(call({}, daemonOf(100, DAEMON))).toBe("unknown");
      expect(call({ CODEX_THREAD_ID: "x" }, shell)).toBe("unknown");
      expect(call({ CODEX_THREAD_ID: "other-id" }, shell)).toEqual({ handle: "other", createdAt: other.createdAt, sessionId: "other-id" });
      expect(call({}, shell)).toBeNull();
      // The processes could not be read, so the id can be that of who started a daemon.
      const partial = [{ pid: 300, ppid: 200, args: "node /opt/yaco agent send" }];
      for (const processes of [[], partial]) {
        expect(call({ CLAUDE_CODE_SESSION_ID: "other-id" }, processes)).toBe("unknown");
        expect(call({}, processes)).toBe("unknown");
      }
    });

    it("gives a new id to the pane when the session has its own process", () => {
      const match = resolveWhoamiMatch({
        ...inPaneOf("starter"),
        hookSessionId: "new-id",
        // A prompt that names the daemon is not the daemon.
        processes: [
          { pid: 100, ppid: 1, args: "bash" },
          { pid: 200, ppid: 100, args: "/opt/codex --no-daemon fix codex app-server --managed-daemon" },
          { pid: 300, ppid: 200, args: "node /opt/yaco agent hook-event SessionStart" },
        ],
        states: [starter, other],
      });
      expect(match).toEqual({ handle: "starter", source: "tmux-pane" });
    });

    it.each([
      ["claude -p review", "claude --resume x", null],
      ["codex exec review", "/opt/bin/claude", null],
      ["/opt/vendor/codex --yolo", "node /opt/bin/codex.js --yolo", "starter"],
      ["/opt/vendor/codex --yolo", "/opt/shims/codex --yolo", "starter"],
      ["claude", "bash /home/x/.yaco/agent-wrapper.sh claude", "starter"],
    ])("gives a new id of %s below %s to %s", (agent, outer, handle) => {
      const match = resolveWhoamiMatch({
        ...inPaneOf("starter"),
        hookSessionId: "new-id",
        processes: [
          { pid: 100, ppid: 1, args: outer },
          { pid: 200, ppid: 100, args: agent },
          { pid: 250, ppid: 200, args: "/bin/sh -c yaco agent hook-event Stop" },
          { pid: 300, ppid: 250, args: "node /opt/yaco agent hook-event Stop" },
        ],
        states: [starter],
      });
      expect(match?.handle ?? null).toBe(handle);
    });

    it("gives no new id of a detached agent to the pane that it began in", () => {
      const match = resolveWhoamiMatch({
        ...inPaneOf("starter"),
        env: { TMUX_PANE: "%1", CLAUDE_CODE_SESSION_ID: "starter-id" },
        hookSessionId: "new-id",
        processes: [
          { pid: 7, ppid: 1, args: "/usr/lib/systemd/systemd --user" },
          { pid: 200, ppid: 7, args: "codex exec review" },
          { pid: 300, ppid: 200, args: "node /opt/yaco agent hook-event SessionStart" },
        ],
        states: [starter],
      });
      expect(match).toBeNull();
    });

    it.each([
      ["still runs", [{ pid: 100, ppid: 1, args: "bash" }, { pid: 110, ppid: 100, args: "claude" }], null],
      ["has ended", [], "starter"],
    ])("gives a new id from a second pane to the session only when its own agent has ended: it %s", (_case, own, handle) => {
      const match = resolveWhoamiMatch({
        env: { TMUX_PANE: "%2" },
        currentPid: 300,
        readPane: () => ({ handle: "starter", pid: 200 }),
        hookSessionId: "new-id",
        processes: [
          ...own,
          { pid: 200, ppid: 1, args: "bash" },
          { pid: 210, ppid: 200, args: "claude" },
          { pid: 300, ppid: 210, args: "node /opt/yaco agent hook-event SessionStart" },
        ],
        states: [{ ...starter, pid: 110 }],
      });
      expect(match?.handle ?? null).toBe(handle);
    });

    it("skips a crashed tombstone and takes the newest live owner", () => {
      const at = (handle: string, createdAt: string, status: SessionState["status"] = "idle") =>
        makeState({ handle, createdAt, status, sessionId: "resumed-id" });
      const match = resolveWhoamiMatch({
        ...inPaneOf("none"),
        hookSessionId: "resumed-id",
        processes: [],
        states: [
          at("older", "2026-06-05T00:00:00.000Z"),
          at("resumed", "2026-06-06T00:00:00.000Z"),
          at("tombstone", "2026-06-07T00:00:00.000Z", "crashed"),
        ],
      });
      expect(match?.handle).toBe("resumed");
    });

    it("keeps an open session's own events while its thread is resumed elsewhere", () => {
      const match = resolveWhoamiMatch({
        ...inPaneOf("starter"),
        hookSessionId: "starter-id",
        processes: daemonOf(100, "/opt/codex --no-daemon"),
        states: [starter, { ...starter, handle: "resuming", pid: 0, createdAt: "2026-06-06T00:00:00.000Z" }],
      });
      expect(match?.handle).toBe("starter");
    });

    it("does not trust the daemon's pane when the starter holds a stolen id", () => {
      const match = resolveWhoamiMatch({
        ...inPaneOf("starter"),
        hookSessionId: "other-id",
        processes: daemonOf(100, DAEMON),
        states: [{ ...starter, sessionId: "other-id" }, { ...other, createdAt: "2026-06-06T00:00:00.000Z" }],
      });
      expect(match?.handle).toBe("other");
    });

    it.each([
      ["no process is listed", []],
      ["a parent is missing", [{ pid: 300, ppid: 200, args: "node yaco" }]],
    ])("drops an unowned id when %s", (_case, processes) => {
      const match = resolveWhoamiMatch({
        ...inPaneOf("starter"),
        hookSessionId: "unowned-id",
        processes,
        states: [starter],
      });
      expect(match).toBeNull();
    });

    it("identifies a tool process in the daemon by its thread id, not the pane", () => {
      const match = resolveWhoamiMatch({
        ...inPaneOf("starter"),
        env: { TMUX_PANE: "%1", CODEX_THREAD_ID: "other-id" },
        processes: daemonOf(100, DAEMON),
        states: [starter, other],
      });
      expect(match).toEqual({ handle: "other", source: "session-id" });
    });
  });

  it("returns null when the current process cannot be tied to yaco state", () => {
    const match = resolveWhoamiMatch({
      env: { TMUX_PANE: "%1", CODEX_THREAD_ID: "missing" },
      currentPid: 300,
      processes: [{ pid: 300, ppid: 1 }],
      states: [makeState()],
      readPane: () => ({ handle: "not-yaco-managed", pid: 100 }),
    });

    expect(match).toBeNull();
  });
});
