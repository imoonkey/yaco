/** Sessions of a tmux server that yaco did not start: the real tmux on a socket of its own,
 *  the real CLI and the real hook command. The agent is a bash that has the name of the
 *  provider in the process table, as a real one. */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionState } from "../../../src/lib/core/agent/model.ts";
import { which } from "../../../src/lib/core/which.ts";
import { handAgentScript } from "../../helpers/hand-agent.ts";

const YACO = resolve(import.meta.dirname, "../../../bin/yaco.mjs");
const TMUX = which("tmux");

let root: string;
let project: string;
let env: NodeJS.ProcessEnv;

const tmux = (...args: string[]): string => execFileSync("tmux", args, { env, encoding: "utf-8" }).trim();
const yaco = (...args: string[]) => spawnSync(process.execPath, [YACO, ...args], { env, cwd: project, encoding: "utf-8" });
const statePath = (handle: string) => join(root, "yaco", "sessions", `${handle}.json`);
const stateOf = (handle: string): SessionState | null =>
  existsSync(statePath(handle)) ? JSON.parse(readFileSync(statePath(handle), "utf-8")) as SessionState : null;

/** A new tmux session of the user, and its first pane. */
const open = (name: string, ...command: string[]): string => {
  const pane = tmux("new-session", "-d", "-P", "-F", "#{pane_id}", "-s", name, "-c", project, ...command);
  // Until the new process has changed its folder, tmux gives the one of the server.
  const end = Date.now() + 5000;
  while (tmux("display-message", "-p", "-t", pane, "#{pane_current_path}") !== project) {
    if (Date.now() > end) throw new Error(`${name} does not start in ${project}`);
  }
  return pane;
};

async function until(what: string, isTrue: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (isTrue()) return;
    await sleep(50);
  }
  throw new Error(`never: ${what}`);
}

/** Start an agent in the shell of a pane, as a person does. */
async function runAgent(pane: string, command = "claude"): Promise<void> {
  tmux("send-keys", "-t", pane, `clear; ${command} ${join(root, "agent.sh")}`, "Enter");
  await until("the agent is up", () => tmux("capture-pane", "-p", "-t", pane).includes("❯"));
}

let turn = 0;
async function hook(pane: string, event: string, input: object = {}): Promise<void> {
  const mark = `<mark ${++turn}>`;
  const json = JSON.stringify({ session_id: "s1", cwd: project, mark, ...input });
  tmux("send-keys", "-t", pane, "-l", `${event} ${json}`);
  tmux("send-keys", "-t", pane, "Enter");
  await until(`${event} ran`, () => {
    const [, after = ""] = tmux("capture-pane", "-p", "-J", "-t", pane).split(mark);
    return after.includes(`did ${event}`);
  });
}

const quit = async (pane: string, handle: string): Promise<void> => {
  const { pid } = stateOf(handle)!;
  tmux("send-keys", "-t", pane, "quit", "Enter");
  await until("the agent ended", () => { try { process.kill(pid, 0); return false; } catch { return true; } });
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "yaco-adopt-")));
  project = join(root, "project");
  const bin = join(root, "bin");
  for (const dir of [project, bin, join(root, "home"), join(root, "yaco")]) mkdirSync(dir);
  for (const name of ["claude", "codex"]) {
    writeFileSync(join(bin, name), `#!/bin/bash\nexec -a ${name} /bin/bash "$@"\n`);
    chmodSync(join(bin, name), 0o755);
  }
  // A tmux that is a script of the user can need the real HOME.
  writeFileSync(join(bin, "tmux"), `#!/bin/sh\nHOME='${process.env["HOME"]}' exec '${TMUX}' "$@"\n`);
  chmodSync(join(bin, "tmux"), 0o755);
  writeFileSync(join(root, "agent.sh"), handAgentScript(YACO));
  env = {
    PATH: `${bin}:${process.env["PATH"]}`, HOME: join(root, "home"), YACO_HOME: join(root, "yaco"),
    // Not in `root`: a helper of `agent rename` can live longer, and without the folder tmux takes the server of the user.
    TMUX_TMPDIR: mkdtempSync(join(tmpdir(), "tmux-")), SHELL: "/bin/sh", TERM: "xterm", LANG: "C.UTF-8", PS1: "$ ",
  };
  execFileSync("tmux", ["-f", "/dev/null", "new-session", "-d", "-s", "keep", "-x", "200", "-y", "50", "sleep 600"], { env });
  tmux("set-environment", "-g", "HOME", env["HOME"]!);
  tmux("set-option", "-g", "default-size", "200x50");
  // Not a login shell: on macOS that puts a real `claude` before the one of the test.
  tmux("set-option", "-g", "default-command", "/bin/sh");
});

afterEach(() => {
  spawnSync("tmux", ["-S", join(env["TMUX_TMPDIR"]!, `tmux-${process.getuid!()}`, "default"), "kill-server"]);
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe.skipIf(!TMUX)("a tmux session that yaco did not start", () => {
  it("is listed as not managed, but not as an agent", () => {
    open("mine");
    const text = yaco("agent", "list", "--all").stdout;
    expect(text).toMatch(/^mine +not managed +project$/m);
    expect(JSON.parse(yaco("agent", "list", "--all", "--json").stdout)).toEqual({ ok: true, data: [] });
    expect(yaco("agent", "list").stdout).not.toContain("mine");
  });

  it("is not listed when the user says no, and nothing in it is adopted", async () => {
    const pane = open("private");
    tmux("set-option", "-t", "private", "@yaco", "off");
    expect(yaco("agent", "list", "--all").stdout).not.toContain("private");
    await runAgent(pane);
    await hook(pane, "SessionStart");
    expect(stateOf("private")).toBeNull();
  });

  it("is an agent session after the first hook of an agent in it", async () => {
    const pane = open("mine");
    await runAgent(pane);
    await hook(pane, "SessionStart");
    expect(stateOf("mine")).toMatchObject({
      handle: "mine", provider: "claude", sessionPath: project, sessionId: "s1", status: "idle", spawnedBy: "user:terminal", pane,
    });
    await hook(pane, "UserPromptSubmit", { prompt_id: "t1" });
    expect(stateOf("mine")).toMatchObject({ status: "processing", turn: { id: "t1" } });
    expect(yaco("agent", "list", "--all").stdout).toMatch(/^mine +processing/m);
    expect(yaco("agent", "list", "--all").stdout).not.toContain("not managed  mine");
  });

  it("is adopted at a prompt too, for an agent that was there before yaco", async () => {
    const pane = open("mine");
    await runAgent(pane);
    await hook(pane, "Stop");
    expect(stateOf("mine")).toBeNull();
    await hook(pane, "UserPromptSubmit", { prompt_id: "t1" });
    expect(stateOf("mine")?.status).toBe("processing");
  });

  it("is captured and killed in the pane of its agent, not in the one that is on the screen", async () => {
    const first = open("mine");
    const second = tmux("split-window", "-P", "-F", "#{pane_id}", "-t", "=mine:");
    const window = tmux("new-window", "-P", "-F", "#{pane_id}", "-t", "=mine:");
    await runAgent(second);
    await hook(second, "SessionStart");
    expect(stateOf("mine")?.pane).toBe(second);
    expect(yaco("agent", "capture", "mine").stdout).toContain("did SessionStart");
    expect(yaco("agent", "list", "--all", "--reconcile").stdout).toMatch(/^mine +idle/m);

    expect(yaco("agent", "kill", "mine").status).toBe(0);
    expect(tmux("list-panes", "-s", "-t", "=mine:", "-F", "#{pane_id}").split("\n").sort()).toEqual([first, window].sort());
    expect(stateOf("mine")).toBeNull();
  });

  it("is not ended by the kill of a crashed agent that had its name", async () => {
    open("mine");
    const crashed = { handle: "mine", provider: "claude", sessionPath: project, pid: 0, sessionId: "s1", status: "crashed", exitCode: 1, createdAt: new Date().toISOString() };
    mkdirSync(join(root, "yaco", "sessions"), { recursive: true });
    writeFileSync(statePath("mine"), JSON.stringify(crashed));
    expect(yaco("agent", "kill", "mine").status).toBe(0);
    expect(stateOf("mine")).toBeNull();
    expect(tmux("list-sessions", "-F", "#{session_name}").split("\n")).toContain("mine");
  });

  it("is not managed again when the agent ends, and a kill then ends no shell of the user", async () => {
    const pane = open("mine");
    await runAgent(pane);
    await hook(pane, "SessionStart");
    await quit(pane, "mine");
    expect(yaco("agent", "list", "--all").stdout).toMatch(/^mine +not managed/m);
    expect(yaco("agent", "kill", "mine").status).toBe(0);
    expect(stateOf("mine")).toBeNull();
    // The same command again does not mean the complete session of the user.
    const again = yaco("agent", "kill", "mine");
    expect(again.status).not.toBe(0);
    expect(again.stderr).toContain("tmux kill-session");
    expect(tmux("list-sessions", "-F", "#{session_name}").split("\n")).toContain("mine");
  });

  it("gets no keys for a dead agent: its pane is a shell of the user", async () => {
    const pane = open("mine");
    await runAgent(pane);
    await hook(pane, "SessionStart");
    const blocked = { ...stateOf("mine")!, status: "blocked", blockReason: "permission" };
    writeFileSync(statePath("mine"), JSON.stringify(blocked));
    process.kill(blocked.pid, "SIGKILL");
    await until("the agent ended", () => { try { process.kill(blocked.pid, 0); return false; } catch { return true; } });
    const file = join(root, "ran-in-the-shell");
    const sent = yaco("agent", "send", "mine", `touch ${file}`);
    expect(sent.status).not.toBe(0);
    expect(sent.stderr).toContain("ended");
    expect(tmux("capture-pane", "-p", "-t", pane)).not.toContain("touch");
    expect(existsSync(file)).toBe(false);
  });

  it("keeps its agent when the same thread ends in another process", async () => {
    const pane = open("mine");
    await runAgent(pane);
    await hook(pane, "SessionStart");
    const other = tmux("split-window", "-P", "-F", "#{pane_id}", "-t", "=mine:");
    await runAgent(other);
    await hook(other, "SessionEnd", { reason: "prompt_input_exit" });
    expect(stateOf("mine")).toMatchObject({ pane, sessionId: "s1" });
  });

  // Only Linux gives the start time of a process.
  it.runIf(process.platform === "linux")("is free for a new agent when another process has the pid of the old one", async () => {
    const pane = open("mine");
    await runAgent(pane);
    await hook(pane, "SessionStart");
    const { pid } = stateOf("mine")!;
    writeFileSync(statePath("mine"), JSON.stringify({ ...stateOf("mine")!, pid: process.pid, sessionId: "old" }));
    await hook(pane, "UserPromptSubmit", { session_id: "s2" });
    expect(stateOf("mine")).toMatchObject({ pid, sessionId: "s2" });
  });

  it("loses its state when the agent says that it ends, not at a `/clear`", async () => {
    const pane = open("mine");
    await runAgent(pane);
    await hook(pane, "SessionStart");
    const { createdAt } = stateOf("mine")!;
    await hook(pane, "SessionEnd", { reason: "clear" });
    await hook(pane, "SessionStart", { session_id: "s2" });
    expect(stateOf("mine")).toMatchObject({ sessionId: "s2", pane, createdAt });
    await hook(pane, "SessionEnd", { session_id: "s2", reason: "prompt_input_exit" });
    expect(stateOf("mine")).toBeNull();
  });

  it("gets a new state for the next agent, also of another provider", async () => {
    const pane = open("mine");
    await runAgent(pane);
    await hook(pane, "SessionStart");
    const { createdAt } = stateOf("mine")!;
    await quit(pane, "mine");
    await runAgent(pane, "codex");
    await hook(pane, "SessionStart", { session_id: "s2" });
    expect(stateOf("mine")).toMatchObject({ provider: "codex", sessionId: "s2" });
    expect(stateOf("mine")!.createdAt).not.toBe(createdAt);
  });

  it("stays with its first agent while a second one runs beside it", async () => {
    const first = open("mine");
    const second = tmux("split-window", "-P", "-F", "#{pane_id}", "-t", "=mine:");
    await runAgent(first);
    await hook(first, "SessionStart");
    await runAgent(second, "codex");
    await hook(second, "SessionStart", { session_id: "s2" });
    await hook(second, "UserPromptSubmit", { session_id: "s2" });
    expect(stateOf("mine")).toMatchObject({ provider: "claude", sessionId: "s1", status: "idle", pane: first });
  });

  it("does not make a command in another pane of the user the agent", async () => {
    const pane = open("mine");
    await runAgent(pane);
    await hook(pane, "SessionStart");
    const other = tmux("split-window", "-P", "-F", "#{pane_id}", "-t", "=mine:");
    const out = join(root, "whoami");
    tmux("send-keys", "-t", other, `'${process.execPath}' '${YACO}' agent whoami > ${out} 2>&1; echo end >> ${out}`, "Enter");
    await until("whoami ran", () => existsSync(out) && readFileSync(out, "utf-8").includes("end"));
    expect(readFileSync(out, "utf-8")).toContain("not inside a yaco-managed agent session");
  });

  it("keeps its agent after a rename", async () => {
    const pane = open("mine");
    await runAgent(pane);
    await hook(pane, "SessionStart");
    expect(yaco("agent", "rename", "mine", "better").status).toBe(0);
    expect(tmux("display-message", "-p", "-t", pane, "#{session_name}")).toBe("better");
    expect(stateOf("better")).toMatchObject({ handle: "better", pane });
    expect(yaco("agent", "capture", "better").stdout).toContain("did SessionStart");
    // The helper that types /rename later still writes into the folder of the test.
    const { createdAt } = stateOf("better")!;
    tmux("kill-session", "-t", "=better");
    await until("the helper ended", () => spawnSync("pgrep", ["-f", `_send-when-input-empty better claude ${createdAt}`]).status === 1);
  });

  it("is the parent of a session that its agent starts", async () => {
    const pane = open("mine");
    await runAgent(pane);
    await hook(pane, "SessionStart");
    const { createdAt } = stateOf("mine")!;
    const lineage = `import("${resolve(import.meta.dirname, "../../../src/commands/agent/start.ts")}").then((m) => console.log(JSON.stringify(m.deriveSessionLineage())))`;
    writeFileSync(join(root, "lineage.sh"), `'${process.execPath}' -e '${lineage}' > '${root}/lineage' 2>&1; echo end >> '${root}/lineage'`);
    tmux("send-keys", "-t", pane, "-l", `tool bash '${root}/lineage.sh'`);
    tmux("send-keys", "-t", pane, "Enter");
    await until("the start ran", () => existsSync(join(root, "lineage")) && readFileSync(join(root, "lineage"), "utf-8").includes("end"));
    expect(JSON.parse(readFileSync(join(root, "lineage"), "utf-8").split("\n")[0]!)).toEqual({
      spawnedBy: "agent", parentSession: "mine", parentCreatedAt: createdAt, parentSessionId: stateOf("mine")!.sessionId,
    });
  });

  it.each([
    ["a run without a terminal UI", "codex exec"],
    ["such a run with options", "codex --norc -O extglob exec"],
    ["the shared server of Codex", "codex app-server"],
  ])("is not adopted for %s", async (_name, command) => {
    const pane = open("mine");
    // The words after the name are the arguments that the process table shows.
    writeFileSync(join(project, command.split(" ").at(-1)!), handAgentScript(YACO));
    tmux("send-keys", "-t", pane, `clear; ${command}`, "Enter");
    await until("it is up", () => tmux("capture-pane", "-p", "-t", pane).includes("❯"));
    await hook(pane, "SessionStart");
    expect(stateOf("mine")).toBeNull();
  });

  it("is not adopted for `claude -p`", async () => {
    const pane = open("mine");
    await runAgent(pane, "CLAUDE_CODE_ENTRYPOINT=sdk-cli claude");
    await hook(pane, "SessionStart");
    expect(stateOf("mine")).toBeNull();
  });

  it("is not adopted on another tmux server", async () => {
    const other = (...args: string[]) => execFileSync("tmux", ["-S", join(root, "work"), ...args], { env, encoding: "utf-8" }).trim();
    other("-f", "/dev/null", "new-session", "-d", "-s", "mine", "-x", "200", "-y", "50", "-c", project, `claude ${join(root, "agent.sh")}`);
    try {
      await until("the agent is up", () => other("capture-pane", "-p", "-t", "=mine:").includes("❯"));
      other("send-keys", "-t", "=mine:", "-l", `SessionStart {"session_id":"s1"}`);
      other("send-keys", "-t", "=mine:", "Enter");
      await until("the hook ran", () => other("capture-pane", "-p", "-t", "=mine:").includes("did SessionStart"));
      expect(stateOf("mine")).toBeNull();
    } finally {
      other("kill-server");
    }
  });
});
