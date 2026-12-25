/** Tests for `yaco task get <id>` and `yaco task list --state <s>`.
 *
 *  Both are pure reads. `get` returns a single record (JSON includes the `id`
 *  the stored graph keys it by; text is a labeled detail block); `--state`
 *  filters the list and composes with `--workset`. Validation and miss paths
 *  surface USAGE / NOT_FOUND CliErrors. Sandboxed repos use the default
 *  `.yaco/plan/tasks` layout.
 */

import { afterAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { runGet } from "../../../../src/commands/task/get.ts";
import { runList } from "../../../../src/commands/task/list.ts";
import { handleTask } from "../../../../src/commands/task/index.ts";
import { CliError, ErrCode } from "../../../../src/lib/core/errors.ts";
import { isOk } from "../../../../src/lib/core/result.ts";

const TMP_ROOTS: string[] = [];

afterAll(() => {
  for (const dir of TMP_ROOTS) rmSync(dir, { recursive: true, force: true });
});

function repoWith(tasks: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), "yaco-task-get-"));
  TMP_ROOTS.push(root);
  const tasksDir = join(root, ".yaco", "plan", "tasks");
  mkdirSync(tasksDir, { recursive: true });
  writeFileSync(join(tasksDir, "tasks.json"), JSON.stringify(tasks));
  return root;
}

describe("in a folder of the plan", () => {
  const T1 = { title: "One", state: "ready", workset: "active" };

  it("the task is that of the project, also below a second, empty plan folder", async () => {
    const repo = realpathSync(repoWith({ t1: T1 }));
    const bundle = join(repo, ".yaco", "plan", "bundle");
    mkdirSync(join(bundle, ".yaco", "plan"), { recursive: true });
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(bundle);
    try {
      for (const sub of ["get", "show"]) {
        const result = await handleTask([sub, "t1"], { json: true });
        expect(isOk(result) && result.value).toMatchObject({ id: "t1", tasksPath: join(repo, ".yaco/plan/tasks") });
      }
    } finally {
      cwd.mockRestore();
    }
  });
});

describe("with a second project", () => {
  const at = async (cwd: string, ...args: string[]) => {
    const spy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
    try {
      const result = await handleTask(args, { json: true });
      return isOk(result) ? (result.value as { tasksPath: string }).tasksPath : null;
    } finally {
      spy.mockRestore();
    }
  };
  const nested = (outer: string, inner: string) => {
    mkdirSync(join(outer, inner, ".yaco/plan/tasks"), { recursive: true });
    writeFileSync(join(outer, inner, ".yaco/plan/tasks/tasks.json"), JSON.stringify({ t1: { title: "Inner" } }));
    return join(outer, inner);
  };

  it.each(["", "src", ".yaco/plan/bundle"])("inside the plan of the first, its folder '%s' reads its own tasks", async (below) => {
    const inner = nested(realpathSync(repoWith({ t1: { title: "Outer" } })), ".yaco/plan/inner");
    expect(await at(join(inner, below), "get", "t1")).toBe(join(inner, ".yaco/plan/tasks"));
  });

  it("without tasks, beside the plan of the first, its plan does not read those of the first", async () => {
    const outer = realpathSync(repoWith({ t1: { title: "Outer" } }));
    await expect(at(join(outer, "b/.yaco/plan"), "get", "t1")).rejects.toMatchObject({ message: expect.stringContaining(join(outer, "b/.yaco/plan/tasks")) });
  });

  it.each(["", "bundle"])("a change from the plan folder '%s' is refused, and makes no second task graph", async (below) => {
    const repo = realpathSync(repoWith({ t1: { title: "One" } }));
    const plan = join(repo, ".yaco/plan");
    execFileSync("git", ["init", "-q", plan]);
    await expect(at(join(plan, below), "set", "t1", "--data", '{"state":"done"}')).rejects.toMatchObject({
      code: ErrCode.NOT_FOUND, message: expect.stringContaining(`the plan of ${repo}.`),
    });
    expect(existsSync(join(plan, ".yaco"))).toBe(false);
  });
});

describe("a task store that is not there", () => {
  it.each([["rm", "t1"], ["attach", "t1", "w-1"], ["detach", "t1", "w-1"], ["archive", "t1"]])("%s makes no plan folder and names --repo", async (...args) => {
    const repo = mkdtempSync(join(tmpdir(), "yaco-task-get-"));
    TMP_ROOTS.push(repo);
    await expect(handleTask([...args, "--repo", repo], { json: true })).rejects.toMatchObject({
      code: ErrCode.NOT_FOUND, message: expect.stringContaining("--repo"),
    });
    expect(existsSync(join(repo, ".yaco"))).toBe(false);
  });
});

describe("task set in a wrong folder", () => {
  const set = (repo: string, data: object) => handleTask(["set", "real", "--data", JSON.stringify(data), "--repo", repo], { json: true });
  const full = { title: "t", description: "d", acceptCriteria: "ok" };

  it("a task that is not there: names the place and makes no folder", async () => {
    const repo = mkdtempSync(join(tmpdir(), "yaco-task-get-"));
    TMP_ROOTS.push(repo);
    await expect(set(repo, { state: "running" })).rejects.toMatchObject({
      code: ErrCode.INVALID, message: expect.stringMatching(/no task 'real' in .*\.yaco\/plan\/tasks.*description, title/),
    });
    expect(existsSync(join(repo, ".yaco"))).toBe(false);
  });

  it("makes no second task graph in a subfolder of a repository", async () => {
    const repo = repoWith({ real: { ...full, parent: null, depends: [], state: "ready" } });
    execFileSync("git", ["init", "-q", repo]);
    const sub = join(repo, "sub");
    mkdirSync(sub);
    await expect(set(sub, full)).rejects.toMatchObject({ code: ErrCode.NOT_FOUND, message: expect.stringContaining(`--repo ${realpathSync(repo)}`) });
    expect(existsSync(join(sub, ".yaco"))).toBe(false);
    await set(repo, { title: "new" });
  });

  it("makes the first task of a registered project in a subfolder", async () => {
    const repo = mkdtempSync(join(tmpdir(), "yaco-task-get-"));
    TMP_ROOTS.push(repo);
    execFileSync("git", ["init", "-q", repo]);
    mkdirSync(join(repo, "sub"));
    writeFileSync(join(repo, "projects.json"), JSON.stringify([{ id: "sub", path: join(realpathSync(repo), "sub") }]));
    vi.stubEnv("YACO_HOME", repo);
    try {
      expect(await set(join(repo, "sub"), full)).toMatchObject({ ok: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("makes the first task of a repository", async () => {
    const repo = mkdtempSync(join(tmpdir(), "yaco-task-get-"));
    TMP_ROOTS.push(repo);
    execFileSync("git", ["init", "-q", repo]);
    expect(await set(repo, full)).toMatchObject({ ok: true });
  });
});

describe("yaco task get", () => {
  it("shows a record with null in its texts", async () => {
    const repo = repoWith({ alpha: { parent: null, depends: [], state: "ready", title: "First", description: null, acceptCriteria: null } });
    expect(await runGet("alpha", { json: false, repo })).toMatchObject({ ok: true });
    expect(await runList({ json: false, repo, grep: "first" })).toMatchObject({ ok: true });
  });

  it("JSON mode returns {id, task, tasksPath, tasksFile} with id included", async () => {
    const repo = repoWith({
      alpha: { parent: null, depends: ["beta"], state: "ready", title: "First" },
    });
    const r = await runGet("alpha", { json: true, repo });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      const v = r.value as {
        id: string;
        task: { state: string; title: string };
        tasksPath: string;
        tasksFile: string;
      };
      expect(v.id).toBe("alpha");
      expect(v.task.state).toBe("ready");
      expect(v.task.title).toBe("First");
      expect(v.tasksPath).toBe(resolve(repo, ".yaco", "plan", "tasks"));
      expect(v.tasksFile).toBe(resolve(repo, ".yaco", "plan", "tasks", "tasks.json"));
    }
  });

  it("reports the task's actual source file in a directory-backed store", async () => {
    const root = mkdtempSync(join(tmpdir(), "yaco-task-get-"));
    TMP_ROOTS.push(root);
    const tasksDir = join(root, ".yaco", "plan", "tasks");
    mkdirSync(join(tasksDir, "alpha"), { recursive: true });
    // Root file holds `beta`; the per-id subdir holds `alpha`.
    writeFileSync(
      join(tasksDir, "tasks.json"),
      JSON.stringify({ beta: { parent: null, depends: [], state: "ready" } }),
    );
    writeFileSync(
      join(tasksDir, "alpha", "tasks.json"),
      JSON.stringify({ alpha: { parent: null, depends: [], state: "ready" } }),
    );
    const r = await runGet("alpha", { json: true, repo: root });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      const v = r.value as { tasksFile: string };
      expect(v.tasksFile).toBe(resolve(tasksDir, "alpha", "tasks.json"));
    }
  });

  it("text mode returns a labeled detail block", async () => {
    const repo = repoWith({
      alpha: {
        parent: "root",
        depends: ["beta", "gamma"],
        state: "running",
        workset: "active",
        title: "First task",
        agents: ["w-1"],
        scope: ["a.ts", "b.ts"],
        acceptCriteria: ["does X", "does Y"],
        description: "A task.",
      },
    });
    const r = await runGet("alpha", { json: false, repo });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      const { text } = r.value as { text: string };
      expect(text).toContain("id:           alpha");
      expect(text).toContain("state:        running");
      expect(text).toContain("title:        First task");
      expect(text).toContain("parent:       root");
      expect(text).toContain("depends:      beta, gamma");
      expect(text).toContain("agents:       w-1");
      expect(text).toContain("scope:        a.ts, b.ts");
      // Multi-line accept criteria align under the value column.
      expect(text).toContain("accept:       does X\n              does Y");
      expect(text).toContain("description:  A task.");
    }
  });

  it("omits absent fields from the text block", async () => {
    const repo = repoWith({
      alpha: { parent: null, depends: [], state: "ready" },
    });
    const r = await runGet("alpha", { json: false, repo });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      const { text } = r.value as { text: string };
      expect(text).toContain("id:");
      expect(text).toContain("state:");
      expect(text).not.toContain("depends:");
      expect(text).not.toContain("title:");
      expect(text).not.toContain("parent:");
    }
  });

  it("throws NOT_FOUND on a missing id", async () => {
    const repo = repoWith({ alpha: { parent: null, depends: [], state: "ready" } });
    try {
      await runGet("nope", { json: true, repo });
      throw new Error("expected NOT_FOUND");
    } catch (e) {
      expect(e).toBeInstanceOf(CliError);
      expect((e as CliError).code).toBe(ErrCode.NOT_FOUND);
    }
  });
});

describe("yaco task list --state", () => {
  const repo = repoWith({
    a: { parent: null, depends: [], state: "running", workset: "active", title: "A" },
    b: { parent: null, depends: [], state: "ready", workset: "active", title: "B" },
    c: { parent: null, depends: [], state: "running", workset: "backlog", title: "C" },
    d: { parent: null, depends: [], state: "done", workset: "active", title: "D" },
  });

  it("filters by state within the default active workset", async () => {
    const r = await runList({ json: true, repo, state: "running" });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      const v = r.value as { tasks: Record<string, unknown> };
      // c is running but backlog → excluded by the default active workset.
      expect(Object.keys(v.tasks)).toEqual(["a"]);
    }
  });

  it("composes with --workset", async () => {
    const r = await runList({ json: true, repo, workset: "all", state: "running" });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      const v = r.value as { tasks: Record<string, unknown> };
      expect(Object.keys(v.tasks).sort()).toEqual(["a", "c"]);
    }
  });

  it("text mode renders the filtered table", async () => {
    const r = await runList({ json: false, repo, workset: "all", state: "done" });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      const { text } = r.value as { text: string };
      expect(text).toBe(`d  done       D\n`);
    }
  });

  it("text mode reports an empty filtered set", async () => {
    const tasksPath = resolve(repo, ".yaco", "plan", "tasks");
    const r = await runList({ json: false, repo, state: "cancelled" });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.value).toEqual({
        text: `(no cancelled tasks in active workset in ${tasksPath})\n`,
      });
    }
  });
});

describe("yaco task dispatcher", () => {
  it("rejects an invalid --state with USAGE", async () => {
    await expect(handleTask(["list", "--state", "bogus"], { json: true })).rejects.toMatchObject({
      code: ErrCode.USAGE,
    });
  });

  it("accepts a valid --state through the dispatcher", async () => {
    const repo = repoWith({
      a: { parent: null, depends: [], state: "running", workset: "active", title: "A" },
    });
    const r = await handleTask(["list", "--state", "running", "--repo", repo], { json: true });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      const v = r.value as { tasks: Record<string, unknown> };
      expect(Object.keys(v.tasks)).toEqual(["a"]);
    }
  });

  it("requires an id for `get` with USAGE", async () => {
    await expect(handleTask(["get"], { json: true })).rejects.toMatchObject({
      code: ErrCode.USAGE,
    });
  });
});
