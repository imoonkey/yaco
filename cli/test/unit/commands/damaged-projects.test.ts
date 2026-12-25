/** A damaged projects.json: what does not need it still answers, and the others name the file. */
import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../../helpers/cli-process.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "yaco-damaged-"));
  mkdirSync(join(home, "sessions"));
  // A crashed session is listed without a look at tmux.
  writeFileSync(join(home, "sessions", "w.json"), JSON.stringify({
    handle: "w", provider: "claude", sessionPath: "/p/demo", pid: 0, sessionId: "s", status: "crashed", createdAt: "2026-01-01T00:00:00.000Z",
  }));
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const run = (...args: string[]) => runCli([...args], { env: { ...process.env, HOME: home, YACO_HOME: home, YACO_AGENT_SESSIONS_DIR: "" } });

it.each(['[{"id":', "{}", "[null]"])("with %j", (text) => {
  writeFileSync(join(home, "projects.json"), text);
  expect(JSON.parse(run("agent", "list", "--all", "--json").stdout).data).toMatchObject([{ name: "w", project: "demo" }]);
  expect(run("agent", "status", "w").stdout).toContain("crashed");
  for (const args of [["project", "list"], ["project", "current"]]) {
    const { status, stderr } = run(...args, "--json");
    expect(status).toBe(3);
    expect(JSON.parse(stderr).error).toMatchObject({ code: "ENV", message: expect.stringContaining(join(home, "projects.json")) });
  }
});
