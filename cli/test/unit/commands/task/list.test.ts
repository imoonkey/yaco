/** Tests for `yaco task list` text/JSON output.
 *
 *  render-foundation re-homed the text branch from `{help}` to `{text}`; the
 *  rendered bytes are unchanged. These pin both the populated table and the
 *  empty-workset message in a sandboxed repo (`.yaco/plan/tasks`).
 */

import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { handleTask } from "../../../../src/commands/task/index.ts";
import { runList } from "../../../../src/commands/task/list.ts";
import { isOk } from "../../../../src/lib/core/result.ts";

const TMP_ROOTS: string[] = [];

afterAll(() => {
  for (const dir of TMP_ROOTS) rmSync(dir, { recursive: true, force: true });
});

function repoWith(tasks: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), "yaco-task-list-"));
  TMP_ROOTS.push(root);
  const tasksDir = join(root, ".yaco", "plan", "tasks");
  mkdirSync(tasksDir, { recursive: true });
  writeFileSync(join(tasksDir, "tasks.json"), JSON.stringify(tasks));
  return root;
}

describe("yaco task list", () => {
  it("text mode returns a `{text}` envelope with the byte-identical table", async () => {
    const repo = repoWith({
      alpha: { parent: null, depends: [], state: "ready", title: "First task" },
      beta: { parent: null, depends: [], state: "done", title: "Second task" },
    });
    const r = await runList({ json: false, repo });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      // Widest id is "alpha" (5); state padded to 9.
      expect(r.value).toEqual({
        text:
          `alpha  ready      First task\n` +
          `beta   done       Second task\n`,
      });
    }
  });

  it("text mode reports the empty-workset message for an empty graph", async () => {
    const repo = repoWith({});
    const tasksPath = resolve(repo, ".yaco", "plan", "tasks");
    const r = await runList({ json: false, repo });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.value).toEqual({ text: `(no active tasks in ${tasksPath})\n` });
    }
  });

  it("JSON mode returns the task graph and paths unchanged", async () => {
    const repo = repoWith({
      alpha: { parent: null, depends: [], state: "ready", title: "First task" },
    });
    const r = await runList({ json: true, repo });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      const v = r.value as { tasks: Record<string, unknown>; tasksPath: string };
      expect(Object.keys(v.tasks)).toEqual(["alpha"]);
      expect(v.tasksPath).toBe(resolve(repo, ".yaco", "plan", "tasks"));
    }
  });

  it("--grep keeps the tasks with the text in the title or the description, in any case", async () => {
    const task = { parent: null, depends: [], state: "ready" };
    const repo = repoWith({
      alpha: { ...task, title: "Retry the Export" },
      beta: { ...task, title: "Second", description: "The export\n  retries twice" },
      gamma: { ...task, title: "Third" },
    });
    const found = async (grep: string) => {
      const r = await runList({ json: true, repo, grep });
      return isOk(r) && Object.keys((r.value as { tasks: object }).tasks);
    };
    expect(await found("EXPORT")).toEqual(["alpha", "beta"]);
    expect(await found("export retries")).toEqual(["beta"]);
    expect(await found("a.*")).toEqual([]);
    const none = await runList({ json: false, repo, grep: "nothing" });
    expect(none).toMatchObject({ value: { text: expect.stringContaining('(no active tasks with "nothing" in ') } });
  });

  it("--grep needs a text", async () => {
    for (const argv of [["list", "--grep"], ["list", "--grep="], ["list", "--grep", " "]]) {
      await expect(handleTask(argv, { json: false })).rejects.toThrow("--grep requires a text");
    }
  });
});

it("names the flag that has no value", async () => {
  for (const flag of ["--data", "--file", "--id", "--repo", "--workset", "--state"]) {
    await expect(handleTask(["list", flag], { json: false })).rejects.toThrow(`${flag} requires a value`);
  }
});

it("rm, archive, get and show take exactly one id", async () => {
  for (const [sub, name] of [["rm", "rm"], ["archive", "archive"], ["get", "get"], ["show", "get"]] as const) {
    for (const ids of [[], ["a", "b"]]) {
      await expect(handleTask([sub, ...ids], { json: false })).rejects.toMatchObject({ code: "USAGE", message: `yaco task ${name} <id>` });
    }
  }
});
