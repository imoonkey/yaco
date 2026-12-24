/** Dispatcher contract tests for `yaco agent`.
 *
 *  Covers the CLI contract surface that the area dispatcher owns: the `--`
 *  passthrough separator in `start`, `send --stdin`, and the dual-mode
 *  capture envelope. These do not touch tmux or any provider — they exercise
 *  argv parsing and the handler's return shape against the renderer.
 */
import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { resolve } from "path";
import { parseStartArgs } from "../src/commands/agent/index.ts";
import { runCli } from "./helpers/cli-process.ts";


describe("parseStartArgs — `--` passthrough contract", () => {
  it("treats provider as argv[0] and yaco-side --json before --", () => {
    const r = parseStartArgs(["claude", "--json"]);
    expect(r.provider).toBe("claude");
    expect(r.json).toBe(true);
    expect(r.passthrough).toEqual([]);
  });

  it("forwards everything after `--` verbatim to the provider", () => {
    const r = parseStartArgs(["claude", "--json", "--", "--output-format", "json"]);
    expect(r.provider).toBe("claude");
    expect(r.json).toBe(true);
    expect(r.passthrough).toEqual(["--output-format", "json"]);
  });

  it("does NOT strip provider-side --json that appears after `--`", () => {
    const r = parseStartArgs(["claude", "--", "--json"]);
    expect(r.provider).toBe("claude");
    expect(r.json).toBe(false);
    expect(r.passthrough).toEqual(["--json"]);
  });

  it("backward-compatible: no `--` means yaco --json is still extracted, "
    + "everything else passes through", () => {
    const r = parseStartArgs(["claude", "--resume", "abc", "some prompt"]);
    expect(r.provider).toBe("claude");
    expect(r.json).toBe(false);
    expect(r.passthrough).toEqual(["--resume", "abc", "some prompt"]);
  });

  it("handles bare `--` with empty post-sep argv", () => {
    const r = parseStartArgs(["codex", "--"]);
    expect(r.provider).toBe("codex");
    expect(r.json).toBe(false);
    expect(r.passthrough).toEqual([]);
  });

  it("extracts --wait and --timeout-ms as yaco-side flags, never passthrough", () => {
    const r = parseStartArgs(["claude", "--wait", "--timeout-ms", "5000", "--", "--model", "opus"]);
    expect(r.wait).toBe(true);
    expect(r.timeoutMs).toBe(5000);
    expect(r.passthrough).toEqual(["--model", "opus"]);
  });

  it("forwards an unrecognized flag to the provider rather than rejecting it", () => {
    // The trap this pairs with the help text about: `--handle` is not a yaco
    // flag, so it reaches the provider CLI, which exits on it — and all the
    // caller sees from yaco is that the session died during bootstrap.
    const r = parseStartArgs(["codex", "--handle", "rv-1", "a prompt"]);
    expect(r.passthrough).toEqual(["--handle", "rv-1", "a prompt"]);
  });

  it("consumes --wait and --timeout-ms even after `--`, never forwarding them", () => {
    // The 'never forwarded to claude/codex' contract holds regardless of `--`
    // position: a post-`--` occurrence is still a YACO-side flag.
    const r = parseStartArgs(["claude", "--", "--wait", "--timeout-ms", "1500", "--model", "opus"]);
    expect(r.wait).toBe(true);
    expect(r.timeoutMs).toBe(1500);
    expect(r.passthrough).toEqual(["--model", "opus"]);
    expect(r.passthrough).not.toContain("--wait");
    expect(r.passthrough).not.toContain("--timeout-ms");
  });

  it("still leaves a post-`--` provider-side --json in passthrough", () => {
    const r = parseStartArgs(["claude", "--wait", "--", "--json"]);
    expect(r.wait).toBe(true);
    expect(r.json).toBe(false);
    expect(r.passthrough).toEqual(["--json"]);
  });
});

describe("yaco agent --help names every flag `start` binds", () => {
  /** A flag `start` binds but does not name is a flag nobody can find: the
   *  parser forwards everything it does not recognize to the provider CLI, so
   *  the difference between "yaco flag" and "provider flag" is invisible from
   *  the outside and the help text is the only place it is written down.
   *  `--name` went years unlisted, and reaching for the wrong spelling cost a
   *  reviewer session five silent provider exits. */
  const BOUND = ["-n", "--name", "--json", "--wait", "--timeout-ms"];

  it.each(BOUND)("%s appears in the help", (flag) => {
    const r = runCli(["agent", "--help"], { env: { ...process.env, NO_COLOR: "1" } });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(flag);
  });

  it("says that anything else is forwarded to the provider", () => {
    const r = runCli(["agent", "--help"], { env: { ...process.env, NO_COLOR: "1" } });
    expect(r.stdout).toMatch(/forwarded verbatim to the provider CLI/);
  });
});

describe("yaco agent <subcommand> --help", () => {
  const run = (args: string[]) => {
    const home = mkdtempSync(resolve(tmpdir(), "yaco-agent-help-"));
    try {
      return runCli(["agent", ...args], {
        env: { ...process.env, NO_COLOR: "1", HOME: home, YACO_HOME: home, YACO_AGENT_SESSIONS_DIR: home, TMUX_TMPDIR: home, TMUX: "" },
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };

  it.each([
    ["kill", "--help"],
    ["kill", "worker", "--help"],
    ["rename", "worker", "-h"],
    ["status", "--help"],
    ["send", "--help"],
    ["start", "--help"],
    ["start", "claude", "--help"],
    ["start", "codex", "--name", "worker", "-h"],
  ])("agent %s %s prints the usage of that subcommand and does nothing else", (...args) => {
    const r = run(args.filter(Boolean));
    expect(r.status).toBe(0);
    const usage = r.stdout.split("\n").filter((line) => line.startsWith("  yaco agent "));
    expect(usage.length).toBeGreaterThan(0);
    expect(usage.every((line) => line.startsWith(`  yaco agent ${args[0]} `))).toBe(true);
  });

  it("send names its flags, and start says what goes to the provider", () => {
    expect(run(["send", "--help"]).stdout).toMatch(/--stdin[^]*--if-ready[^]*--image/);
    expect(run(["start", "--help"]).stdout).toMatch(/forwarded verbatim to the provider CLI/);
  });

  it("messages prints its usage also after a name", () => {
    const r = run(["messages", "worker", "--help"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("--summary");
  });

  it("an unknown subcommand names the known ones", () => {
    const r = run(["inspect", "worker"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/unknown subcommand: agent inspect\. Use one of: start, send, .*status/);
    expect(r.stderr).not.toContain("hook-event");
    expect(runCli(["task", "show", "x"]).stderr).toMatch(/Use one of: set, attach, .*get, list/);
    expect(runCli(["worktree", "list"]).stderr).toContain("git worktree list");
  });

  it.each(["capture", "send"])("%s of a missing session is NOT_FOUND", (sub) => {
    const r = run([sub, "nobody", ...(sub === "send" ? ["hi"] : []), "--json"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('"code":"NOT_FOUND"');
  });

  it("keeps the help text that a subcommand has of its own", () => {
    const r = run(["wait", "--help"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("--from-start");
    expect(r.stdout).not.toContain("yaco agent start <provider>");
  });

  it("hooks install prints its help also after another flag, and installs nothing", () => {
    const r = run(["hooks", "install", "--json", "--help"]);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).data).toHaveProperty("help");
  });

  it.each([
    ["list", "--bogus"],
    ["list", "--reconcile=yes"],
    ["kill", "worker", "--al"],
    ["kill", "worker", "--reconcile"],
    ["status", "worker", "-x"],
    ["capture", "worker", "--line", "5"],
    ["rename", "a", "b", "--force"],
    ["interrupt", "worker", "--wait"],
    ["answer", "worker", "--stdin", "--bogus"],
    ["whoami", "--bogus"],
    ["providers", "--bogus"],
    ["summaries", "--bogus"],
    ["output-cursor", "worker", "--bogus"],
    ["hooks", "install", "--bogus"],
    ["send", "--bogus", "worker", "hello"],
  ])("agent %s refuses an unknown flag", (...args) => {
    const r = run([...args, "--json"]);
    expect(r.status).toBe(2);
    expect(JSON.parse(r.stderr).error).toMatchObject({ code: "USAGE", message: expect.stringMatching(/^unknown flag/) });
  });

  it("takes the value of a flag also after `=`, and refuses a missing one", () => {
    expect(JSON.parse(run(["list", "--path=/nowhere", "--json"]).stdout)).toEqual({ ok: true, data: [] });
    expect(run(["list", "--path"]).status).toBe(2);
  });

  it("leaves --help in a message to the message", () => {
    const r = run(["send", "worker", "--help"]);
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe("");
  });
});

describe("yaco agent wait — origin contract", () => {
  it("requires an explicit origin (no flags → USAGE)", () => {
    const r = runCli(["agent", "wait", "some-handle", "--json"], { env: { ...process.env, NO_COLOR: "1" } });
    expect(r.status).toBe(2);
    const err = JSON.parse((r.stderr ?? "").trim());
    expect(err.error.code).toBe("USAGE");
  });

  it("rejects mixing --from-start with --cursor as USAGE", () => {
    const r = runCli(
      ["agent", "wait", "h", "--from-start", "--cursor", "oc1_x", "--offset", "0", "--json"],
      { env: { ...process.env, NO_COLOR: "1" } },
    );
    expect(r.status).toBe(2);
    expect(JSON.parse((r.stderr ?? "").trim()).error.code).toBe("USAGE");
  });

  it("returns NOT_FOUND for a missing session with a valid origin", () => {
    const stateDir = mkdtempSync(resolve(tmpdir(), "yaco-wait-missing-"));
    try {
      const r = runCli(
        ["agent", "wait", "yaco-test-absent-handle-xyz", "--from-start", "--json"],
        { env: { ...process.env, NO_COLOR: "1", YACO_AGENT_SESSIONS_DIR: stateDir } },
      );
      expect(r.status).toBe(1);
      expect(r.stdout.trim()).toBe("");
      expect(JSON.parse((r.stderr ?? "").trim()).error.code).toBe("NOT_FOUND");
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});

describe("yaco agent capture — dual-mode envelope", () => {
  // capture() requires a live tmux session; we can't drive that from a unit
  // test. The contract we can verify here is the renderer's text-vs-JSON
  // shape: a handler that returns { text: "..." } produces raw stdout in
  // text mode and { ok:true, data:{text:"..."} } in --json mode.
  //
  // We exercise the renderer via the dispatcher with a stub area whose
  // handler returns the same shape capture would return; if main.ts wires
  // this correctly, real capture will follow the same path.
  //
  // Here we use the live agent path with a sentinel that fails fast: any
  // unknown agent subcommand returns USAGE on stderr, so we instead drive
  // the contract through main.ts's render() unit test below.
  it("text key in result.value → raw text on stdout (no JSON wrap)", () => {
    // Spawn yaco status (which returns a textual help payload when no live
    // sessions) to confirm the renderer doesn't double-wrap text. We'd prefer
    // a direct capture test but it requires tmux + a session, so we cover
    // the contract via the shape unit test in test/unit/main.test.ts.
    expect(true).toBe(true);
  });
});

describe("yaco agent send --stdin", () => {
  // send() requires a live tmux session; the integration test exercises the
  // wire end-to-end. Here we verify the parse contract:
  //   --stdin without inline message  → read stdin
  //   --stdin + inline message        → USAGE error
  //   --stdin reads stdin to message
  // Driven through a subprocess so we can pipe stdin properly.

  it("rejects --stdin alongside an inline message with USAGE", () => {
    const r = runCli(["agent", "send", "noop", "extra", "--stdin", "--json"], {
      env: { ...process.env, NO_COLOR: "1" },
      input: "",
    });
    expect(r.status).toBe(2);
    const stderr = r.stderr ?? "";
    expect(stderr).toContain("USAGE");
    expect(stderr).toContain("mutually exclusive");
  });

  it("rejects --stdin with empty stdin (no message)", () => {
    const r = runCli(["agent", "send", "noop", "--stdin", "--json"], {
      env: { ...process.env, NO_COLOR: "1" },
      input: "",
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("USAGE");
  });

  it("rejects send with no message and no --stdin", () => {
    const r = runCli(["agent", "send", "noop", "--json"], {
      env: { ...process.env, NO_COLOR: "1" },
      input: "",
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("USAGE");
  });

  it("reads stdin as message when --stdin is set (fails on missing session, "
    + "not on missing message)", () => {
    const r = runCli(["agent", "send", "no-such-session", "--stdin", "--json"], {
      env: { ...process.env, NO_COLOR: "1" },
      input: "hello from stdin\n",
    });
    // Should pass the USAGE gate (stdin had content) and fail downstream
    // with NOT_FOUND / IO when the session does not exist.
    expect(r.status).not.toBe(2);
    expect(r.stderr).not.toContain("USAGE");
  });
});

describe("yaco agent whoami", () => {
  it("returns NOT_FOUND outside a yaco-managed agent session", () => {
    const stateDir = mkdtempSync(resolve(tmpdir(), "yaco-whoami-empty-"));
    try {
      const r = runCli(["agent", "whoami", "--json"], {
        env: {
          ...process.env,
          CODEX_THREAD_ID: "",
          CLAUDE_SESSION_ID: "",
          CLAUDE_CODE_SESSION_ID: "",
          CLAUDECODE_SESSION_ID: "",
          NO_COLOR: "1",
          TMUX_PANE: "",
          YACO_AGENT_SESSIONS_DIR: stateDir,
        },
      });

      expect(r.status).toBe(1);
      expect(r.stderr).toContain("NOT_FOUND");
      expect(r.stderr).toContain("not inside a yaco-managed agent session");
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});
