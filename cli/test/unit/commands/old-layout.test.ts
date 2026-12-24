import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { runAllChecks } from "../../../src/commands/doctor.ts";
import { runCli } from "../../helpers/cli-process.ts";

let repo: string;
beforeEach(() => { repo = mkdtempSync(join(tmpdir(), "yaco-old-layout-")); });
afterEach(() => rmSync(repo, { recursive: true, force: true }));

function write(path: string, text: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}
const TASKS = JSON.stringify({ a: { title: "A", state: "ready" } });
const list = async (...flags: string[]) => (await runCli(["task", "list", "--repo", repo, ...flags])).stdout;
const doctor = async () => (await runAllChecks(repo)).checks.find((c) => c.name === "task-graph")!;

it.each(["plan/tasks/tasks.json", "plan/tasks/a/tasks.json"])("names the move when the tasks are in %s", async (file) => {
  write(file, TASKS);
  const command = "mkdir -p .yaco && git mv plan .yaco/plan";
  expect(await list()).toContain(command);
  expect(JSON.parse(await list("--json")).data).toMatchObject({ tasks: {}, hint: expect.stringContaining(command) });
  expect(await doctor()).toMatchObject({ status: "skip", detail: expect.stringContaining(command) });
});

it("project add leaves an old plan for the move and names it", async () => {
  execFileSync("git", ["init", "-q"], { cwd: repo });
  write("plan/tasks/tasks.json", TASKS);
  const env = { ...process.env, YACO_HOME: join(repo, "yaco-home") };
  const command = "mkdir -p .yaco && git mv plan .yaco/plan";
  expect(runCli(["project", "add", "old", repo], { env }).stdout).toContain(command);
  expect(existsSync(join(repo, ".yaco"))).toBe(false);
  expect(await list()).toContain(command);
});

it("has a command for a plan in git and for a private one", async () => {
  write("plan/tasks/tasks.json", TASKS);
  expect(await list()).toContain("git mv plan .yaco/plan");
  expect(await list()).toContain("mv plan .yaco/plan && yaco plan init");
});

it("names the target when plan is a link", async () => {
  write("elsewhere/tasks/tasks.json", TASKS);
  symlinkSync("elsewhere", join(repo, "plan"));
  expect(await list()).toContain("link");
  expect(await list()).not.toContain("mv plan");
});

it("follows a yaco.toml before a plan folder", async () => {
  write("yaco.toml", '[paths]\nplan = "work"\n');
  write("plan/tasks/tasks.json", TASKS);
  expect(await list()).toContain("yaco.toml");
  expect(await list()).toContain("yaco plan init");
  expect(await list()).not.toContain("mv plan");
  expect((await doctor()).detail).toContain("yaco.toml");
});

it("says nothing about a plan folder of the project itself, or after the move", async () => {
  write("plan/tasks/first.md", "# My plan\n");
  write(".worktrees/x/file", "");
  expect(await list()).not.toContain("mv plan");
  expect((await doctor()).detail).not.toContain("mv plan");

  write("plan/tasks/tasks.json", TASKS);
  mkdirSync(join(repo, ".yaco/plan"), { recursive: true });
  expect(await list()).not.toContain("mv plan");
  expect(JSON.parse(await list("--json")).data).not.toHaveProperty("hint");
  expect((await doctor()).detail).not.toContain("mv plan");
});
