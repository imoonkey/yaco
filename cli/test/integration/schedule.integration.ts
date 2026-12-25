/** `yaco schedule` and the app server on one YACO_HOME: the real CLI, the real server of
 *  this checkout and a real tmux, with a stub `codex`. HOME, the provider folders, the
 *  tmux server and the port are those of the test. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { CLI_ENTRY, runCli } from "../helpers/cli-process.ts";

const SERVER_DIR = resolve(import.meta.dirname, "../../../app/server");
const hasTmux = spawnSync("tmux", ["-V"]).status === 0;

let sandbox: string;
let project: string;
let env: NodeJS.ProcessEnv;
let server: ChildProcess | undefined;
let api: string;

interface View {
  id: string; name: string; project: string; provider: string; prompt: string; cron: string; enabled: boolean;
  nextRun: string | null;
  lastRun: { at: string; session?: string; error?: string } | null;
}
interface Answer { timeZone: string; isServerRunning: boolean; schedule: View; schedules: View[] }

function yaco(args: string[], input?: string): Answer {
  const { status, stdout, stderr } = runCli(["schedule", ...args, "--json"], { cwd: project, env, input });
  expect(status, stderr).toBe(0);
  return (JSON.parse(stdout) as { data: Answer }).data;
}

function failure(args: string[]): { code: string; message: string } {
  const { status, stdout, stderr } = runCli(["schedule", ...args, "--json"], { cwd: project, env });
  expect(status).not.toBe(0);
  expect(stdout).toBe("");
  return (JSON.parse(stderr) as { error: { code: string; message: string } }).error;
}

const list = () => yaco(["list"]).schedules;
const find = (name: string) => list().find((s) => s.name === name)!;

async function freePort(): Promise<number> {
  return await new Promise((done) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => done(port));
    });
  });
}

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), "ysched-"));
  project = join(sandbox, "demo");
  const bin = join(sandbox, "bin");
  for (const dir of [project, bin, join(sandbox, "tmux"), join(sandbox, "home"), join(sandbox, "yaco")]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  symlinkSync(process.execPath, join(bin, "node"));
  writeFileSync(join(bin, "codex"), "#!/bin/sh\ncat > /dev/null\n");
  chmodSync(join(bin, "codex"), 0o755);
  writeFileSync(join(sandbox, "yaco", "projects.json"), JSON.stringify([{ id: "demo", path: project }]));
  // No tool out of the real HOME: a wrapper there needs that HOME.
  const path = (process.env["PATH"] ?? "").split(delimiter).filter((dir) => dir && !dir.startsWith(homedir()));
  env = {
    PATH: [bin, ...path].join(delimiter),
    HOME: join(sandbox, "home"),
    YACO_HOME: join(sandbox, "yaco"),
    YACO_PATH: CLI_ENTRY,
    CLAUDE_CONFIG_DIR: join(sandbox, "claude"),
    CODEX_HOME: join(sandbox, "codex"),
    TMUX_TMPDIR: join(sandbox, "tmux"),
    TERM: "xterm-256color",
    LANG: "C.UTF-8",
  };
});

afterAll(async () => {
  server?.kill();
  const tmux = (...args: string[]) =>
    spawnSync("tmux", ["-S", join(sandbox, "tmux", `tmux-${process.getuid!()}`, "default"), ...args], { encoding: "utf-8" }).stdout ?? "";
  const agents = tmux("list-panes", "-a", "-F", "#{pane_pid}").split("\n").filter(Boolean).map(Number);
  tmux("kill-server");
  // An agent that ends writes its state, and makes the folder again.
  await vi.waitFor(() => { for (const pid of agents) expect(() => process.kill(pid, 0)).toThrow(); }, { timeout: 10_000 });
  rmSync(sandbox, { recursive: true, force: true });
});

describe.skipIf(!hasTmux).sequential("yaco schedule", () => {
  it("adds, lists, changes and deletes while the server is down", () => {
    const added = yaco(["add", "nightly", "--cron", "0 3 * * *", "--provider", "codex", "--stdin"], "Look at it.\nSay what's new.");
    expect(added).toMatchObject({
      isServerRunning: false,
      schedule: { name: "nightly", project: "demo", provider: "codex", prompt: "Look at it.\nSay what's new.", enabled: true, lastRun: null },
    });
    expect(new Date(added.schedule.nextRun!).getHours()).toBe(3);

    writeFileSync(join(project, "prompt.md"), "from a file");
    expect(yaco(["set", "nightly", "--name", "daily", "--file", "prompt.md", "--off"]).schedule)
      .toMatchObject({ id: added.schedule.id, name: "daily", prompt: "from a file", cron: "0 3 * * *", nextRun: null });
    expect(list()).toHaveLength(1);

    // A flag before the name, and a broken run of another schedule.
    const runs = join(sandbox, "yaco", "schedule-runs", added.schedule.id);
    mkdirSync(runs, { recursive: true });
    writeFileSync(join(runs, "1.json"), "{");
    const early = runCli(["schedule", "add", "--json", "other", "--cron", "0 3 * * *", "--prompt", "y"], { cwd: project, env });
    expect(JSON.parse(early.stdout)).toMatchObject({ ok: true, data: { schedule: { name: "other" } } });
    rmSync(runs, { recursive: true });
    yaco(["rm", "other"]);

    const text = runCli(["schedule", "list"], { cwd: project, env }).stdout;
    expect(text).toContain('daily  demo  codex  "0 3 * * *"  off  never ran');
    expect(text).toContain("the YACO server does not run");

    yaco(["rm", "daily"]);
    expect(list()).toEqual([]);
  });

  it("says what is wrong, and changes nothing", () => {
    expect(failure(["add", "x", "--cron", "daily", "--prompt", "y"])).toMatchObject({ code: "INVALID" });
    expect(failure(["add", "x", "--cron", "0 3 * * *"])).toMatchObject({ code: "INVALID" });
    expect(failure(["add", "x", "--prompt", "y", "--stdin"])).toMatchObject({ code: "USAGE" });
    expect(failure(["add", "x", "--time", "3"])).toMatchObject({ code: "USAGE" });
    expect(failure(["set", "x"])).toMatchObject({ code: "USAGE" });
    expect(failure(["rm", "x"])).toMatchObject({ code: "NOT_FOUND" });
    expect(list()).toEqual([]);
  });

  it("runs now with the server down, and only one time in a minute", () => {
    yaco(["add", "now", "--cron", "0 3 * * *", "--provider", "codex", "--prompt", "look", "--off"]);
    const { schedule } = yaco(["run", "now"]);
    expect(schedule.lastRun?.session).toMatch(/^now-\d{4}-\d{4}$/);
    const state = JSON.parse(readFileSync(join(sandbox, "yaco", "sessions", `${schedule.lastRun!.session}.json`), "utf-8"));
    expect(state).toMatchObject({ provider: "codex", sessionPath: project, spawnedBy: "schedule" });
    expect(state.parentSession).toBeUndefined();
    expect(failure(["run", "now"])).toMatchObject({ code: "CONFLICT", message: expect.stringContaining("in this minute") });
    // As if that run started a minute earlier: now only its session can stop a new one.
    const runs = join(sandbox, "yaco", "schedule-runs", schedule.id);
    const [file] = readdirSync(runs);
    renameSync(join(runs, file!), join(runs, `${parseInt(file!, 10) - 1}.json`));
    expect(failure(["run", "now"])).toMatchObject({ code: "CONFLICT", message: "the last run still works" });
    const soon = new Date(Date.now() + 60_000).toISOString();
    expect(failure(["run", "--due", soon])).toMatchObject({ code: "USAGE" });
    expect(failure(["run", "--due", "2099-01-01T00:00:00Z"])).toMatchObject({ code: "USAGE" });
  });

  it("keeps the error of a start that fails", () => {
    yaco(["add", "broken", "--cron", "0 3 * * *", "--provider", "claude", "--prompt", "look", "--off"]);
    const claude = spawnSync("which", ["claude"], { env }).status === 0;
    if (claude) return; // The real one is outside HOME: do not start it.
    expect(failure(["run", "broken"])).toMatchObject({ code: "IO", message: expect.stringContaining("claude not found") });
    expect(find("broken").lastRun?.error).toMatch(/^claude not found/);
  });

  it("shares the file with a running server, which starts what the CLI added", async () => {
    const port = await freePort();
    api = `http://127.0.0.1:${port}/api/schedules`;
    server = spawn(process.execPath, ["--conditions=development", "--import", "tsx", "src/index.ts"], {
      cwd: SERVER_DIR, env: { ...env, WORKFLOW_PORT: String(port) }, stdio: "ignore",
    });
    await expect.poll(async () => (await fetch(api).catch(() => null))?.status, { timeout: 30_000 }).toBe(200);
    await expect.poll(() => yaco(["list"]).isServerRunning, { timeout: 10_000 }).toBe(true);

    // The CLI and the server change the file at the same time.
    const input = { project: "demo", provider: "codex", prompt: "look", cron: "0 3 * * *", enabled: false };
    const byServer = Array.from({ length: 4 }, (_, i) => fetch(api, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: `server-${i}`, ...input }),
    }));
    for (let i = 0; i < 4; i++) yaco(["add", `cli-${i}`, "--cron", "0 3 * * *", "--prompt", "look", "--off"]);
    for (const res of await Promise.all(byServer)) expect(res.status).toBe(200);
    expect(list().filter((s) => /^(cli|server)-/.test(s.name))).toHaveLength(8);

    // The timer starts it, with no restart.
    yaco(["add", "soon", "--cron", "* * * * *", "--provider", "codex", "--prompt", "look"]);
    await expect.poll(() => find("soon").lastRun?.session, { timeout: 90_000, interval: 1000 }).toMatch(/^soon-\d{4}-\d{4}$/);
    const { schedules } = await (await fetch(api)).json() as Answer;
    expect(schedules.find((s) => s.name === "soon")?.lastRun).toEqual(find("soon").lastRun);

    server.kill();
    await expect.poll(() => yaco(["list"]).isServerRunning, { timeout: 10_000 }).toBe(false);
  });
});
