/** Tests for the `yaco project` registry surface: list / add / remove.
 *
 *  Exercises (via the area dispatcher, with a sandboxed YACO_HOME):
 *   - list: ok envelope carries projects + projectsFile
 *   - add: success; URL-safe name, absolute existing dir, duplicate name,
 *     duplicate normalized path validation
 *   - remove: by-name removal; NOT_FOUND when missing
 *   - --json envelope shapes via subprocess
 */

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { handleProject } from "../../../../src/commands/project/index.ts";
import { isOk } from "../../../../src/lib/core/result.ts";
import { runCli } from "../../../helpers/cli-process.ts";


const ORIGINAL_YACO_HOME = process.env["YACO_HOME"];
const TMP_ROOTS: string[] = [];

afterAll(() => {
  for (const dir of TMP_ROOTS) rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
  if (ORIGINAL_YACO_HOME === undefined) delete process.env["YACO_HOME"];
  else process.env["YACO_HOME"] = ORIGINAL_YACO_HOME;
});

interface Fix {
  root: string;
  yacoHome: string;
  dir: (name: string) => string;
}

function fixture(): Fix {
  const root = mkdtempSync(join(tmpdir(), "yaco-project-registry-"));
  TMP_ROOTS.push(root);
  const yacoHome = join(root, ".yaco");
  mkdirSync(yacoHome, { recursive: true });
  process.env["YACO_HOME"] = yacoHome;
  return {
    root,
    yacoHome,
    dir: (name: string) => {
      const p = join(root, name);
      mkdirSync(p, { recursive: true });
      return realpathSync(p);
    },
  };
}

async function expectThrowCode(fn: () => Promise<unknown>, code: string): Promise<void> {
  try {
    await fn();
    expect.unreachable("expected throw");
  } catch (e) {
    expect((e as { code?: string }).code).toBe(code);
  }
}

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

function registryRaw(fix: Fix): Array<{ id: string; path: string }> {
  return JSON.parse(readFileSync(join(fix.yacoHome, "projects.json"), "utf-8"));
}

describe("yaco project list", () => {
  it("returns an empty list (and the registry path) before any add", async () => {
    const fix = fixture();
    const r = await handleProject(["list"], { json: true });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      const v = r.value as { projects: unknown[]; projectsFile: string };
      expect(v.projects).toEqual([]);
      expect(v.projectsFile).toBe(join(fix.yacoHome, "projects.json"));
    }
  });

  it("returns added projects", async () => {
    const fix = fixture();
    const path = fix.dir("alpha");
    await handleProject(["add", "alpha", path], { json: true });
    const r = await handleProject(["list"], { json: true });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      const v = r.value as { projects: Array<{ name: string; path: string }> };
      expect(v.projects).toEqual([{ name: "alpha", path }]);
    }
  });

  // render-foundation: text mode re-homed from `{help}` to `{text}`, byte output
  // unchanged. Pin the exact rendered table.
  it("text mode returns a `{text}` envelope with the byte-identical table", async () => {
    const fix = fixture();
    const path = fix.dir("alpha");
    await handleProject(["add", "alpha", path], { json: true });
    const projectsFile = join(fix.yacoHome, "projects.json");
    const r = await handleProject(["list"], { json: false });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.value).toEqual({
        text: `projects (${projectsFile}):\n  alpha  ${path}\n`,
      });
    }
  });
});

describe("yaco project add", () => {
  it("without arguments registers the repository of the current folder, else that folder", () => {
    const fix = fixture();
    const add = (cwd: string) => JSON.parse(runCli(["project", "add", "--json"], { cwd, env: { ...process.env, YACO_HOME: fix.yacoHome } }).stdout).data.project;
    const path = fix.dir("recipe-box");
    expect(add(path)).toEqual({ name: "recipe-box", path });
    const repo = fix.dir("shop");
    execFileSync("git", ["init", "-q", repo]);
    expect(add(fix.dir("shop/src"))).toEqual({ name: "shop", path: repo });
  });

  it("registers a name -> absolute directory", async () => {
    const fix = fixture();
    const path = fix.dir("alpha");
    const r = await handleProject(["add", "alpha", path], { json: true });
    expect(isOk(r)).toBe(true);
    expect(registryRaw(fix)).toEqual([{ id: "alpha", path }]);
  });

  it("returns { project, projectsFile } in the json envelope", async () => {
    const fix = fixture();
    const path = fix.dir("alpha");
    const r = await handleProject(["add", "alpha", path], { json: true });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.value).toEqual({
        project: { name: "alpha", path },
        projectsFile: join(fix.yacoHome, "projects.json"),
        plan: null, // not a git repo: nothing to init
      });
    }
  });

  it("initializes a private plan repo when the path is a git root", async () => {
    const fix = fixture();
    const path = fix.dir("repo");
    git(path, "init", "--initial-branch=main");
    const r = await handleProject(["add", "repo", path], { json: true });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect((r.value as { plan: { initialized: boolean } }).plan.initialized).toBe(true);
    expect(existsSync(join(path, ".yaco", "plan", ".git"))).toBe(true);
    expect(readFileSync(join(path, ".git", "info", "exclude"), "utf-8")).toContain("/.yaco/plan\n");
  });

  it("adds a project whose .gitignore has .yaco/, and says why it has no plan repo", async () => {
    const path = fixture().dir("ignores");
    git(path, "init", "-q");
    writeFileSync(join(path, ".gitignore"), ".yaco/\n");
    const r = await handleProject(["add", "ignores", path], { json: true });
    expect(r).toMatchObject({ value: { project: { name: "ignores" }, plan: null, hint: expect.stringContaining(".gitignore") } });
    expect(existsSync(join(path, ".yaco"))).toBe(false);
  });

  it("leaves a plan the host repo commits alone", async () => {
    const fix = fixture();
    const path = fix.dir("tracked");
    git(path, "init", "--initial-branch=main");
    mkdirSync(join(path, ".yaco", "plan"), { recursive: true });
    writeFileSync(join(path, ".yaco", "plan", "progress.json"), "{}\n");
    git(path, "add", ".yaco/plan");
    git(path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "plan");
    const r = await handleProject(["add", "tracked", path], { json: true });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect((r.value as { plan: unknown }).plan).toBeNull();
    expect(existsSync(join(path, ".yaco", "plan", ".git"))).toBe(false);
  });

  it("rejects a non URL-safe name with INVALID", async () => {
    const fix = fixture();
    const path = fix.dir("alpha");
    await expectThrowCode(() => handleProject(["add", "bad name", path], { json: false }), "INVALID");
  });

  it("rejects a non-absolute path with INVALID", async () => {
    fixture();
    await expectThrowCode(() => handleProject(["add", "alpha", "relative/dir"], { json: false }), "INVALID");
  });

  it("rejects a non-existent directory with INVALID", async () => {
    const fix = fixture();
    await expectThrowCode(
      () => handleProject(["add", "alpha", join(fix.root, "missing")], { json: false }),
      "INVALID",
    );
  });

  it("rejects a duplicate name with CONFLICT", async () => {
    const fix = fixture();
    await handleProject(["add", "alpha", fix.dir("a")], { json: true });
    await expectThrowCode(
      () => handleProject(["add", "alpha", fix.dir("b")], { json: false }),
      "CONFLICT",
    );
  });

  it("rejects a duplicate normalized path with CONFLICT", async () => {
    const fix = fixture();
    const path = fix.dir("alpha");
    await handleProject(["add", "alpha", path], { json: true });
    // Trailing slash normalizes to the same path -> conflict on a new name.
    await expectThrowCode(
      () => handleProject(["add", "beta", path + "/"], { json: false }),
      "CONFLICT",
    );
  });

  it("rejects an equivalent absolute path (.. segments) with CONFLICT", async () => {
    const fix = fixture();
    const path = fix.dir("alpha");
    await handleProject(["add", "alpha", path], { json: true });
    // /root/alpha/../alpha resolves to /root/alpha -> same directory.
    await expectThrowCode(
      () => handleProject(["add", "beta", join(path, "..", "alpha")], { json: false }),
      "CONFLICT",
    );
  });

  it("stores a canonical path (collapses .. segments)", async () => {
    const fix = fixture();
    const path = fix.dir("alpha");
    await handleProject(["add", "alpha", join(path, "..", "alpha")], { json: true });
    expect(registryRaw(fix)).toEqual([{ id: "alpha", path }]);
  });

  it("rejects the bare '.' and '..' names with INVALID", async () => {
    const fix = fixture();
    const path = fix.dir("alpha");
    await expectThrowCode(() => handleProject(["add", ".", path], { json: false }), "INVALID");
    await expectThrowCode(() => handleProject(["add", "..", path], { json: false }), "INVALID");
  });

  it("rejects names with leading/trailing whitespace with INVALID (no mutation)", async () => {
    const fix = fixture();
    const path = fix.dir("alpha");
    await expectThrowCode(() => handleProject(["add", " alpha ", path], { json: false }), "INVALID");
    await expectThrowCode(() => handleProject(["add", "alpha ", path], { json: false }), "INVALID");
    await expectThrowCode(() => handleProject(["add", " alpha", path], { json: false }), "INVALID");
    // Nothing was stored under any whitespace-trimmed name.
    const r = await handleProject(["list"], { json: true });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect((r.value as { projects: unknown[] }).projects).toEqual([]);
  });
});

describe("yaco project remove", () => {
  it("removes by name", async () => {
    const fix = fixture();
    await handleProject(["add", "alpha", fix.dir("a")], { json: true });
    await handleProject(["add", "beta", fix.dir("b")], { json: true });
    const r = await handleProject(["remove", "alpha"], { json: true });
    expect(isOk(r)).toBe(true);
    expect(registryRaw(fix).map((p) => p.id)).toEqual(["beta"]);
  });

  it("returns { removed: true, project, projectsFile } in the json envelope", async () => {
    const fix = fixture();
    const path = fix.dir("alpha");
    await handleProject(["add", "alpha", path], { json: true });
    const r = await handleProject(["remove", "alpha"], { json: true });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.value).toEqual({
        removed: true,
        project: { name: "alpha", path },
        projectsFile: join(fix.yacoHome, "projects.json"),
      });
    }
  });

  it("returns NOT_FOUND when the name is missing", async () => {
    fixture();
    await expectThrowCode(() => handleProject(["remove", "ghost"], { json: false }), "NOT_FOUND");
  });
});

describe("yaco project — argument validation", () => {
  it("reads what follows `--` as names, not flags", async () => {
    const fix = fixture();
    for (const name of ["a", "b"]) await handleProject(["add", "--json", "--", name, fix.dir(name)], { json: false });
    await expectThrowCode(() => handleProject(["reorder", "--json", "--", "b", "a", "--json"], { json: false }), "INVALID");
    await expectThrowCode(() => handleProject(["remove", "--json", "--", "--help"], { json: false }), "NOT_FOUND");
    expect(registryRaw(fix).map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("add takes at most a name and a path", async () => {
    fixture();
    await expect(handleProject(["add", "a", "/b", "c"], { json: false })).rejects.toThrow(/yaco project add/);
  });

  it("remove requires <name>", async () => {
    fixture();
    await expect(handleProject(["remove"], { json: false })).rejects.toThrow(/yaco project remove/);
  });

  it("rejects move-only flags on non-move subcommands (and does not mutate)", async () => {
    const fix = fixture();
    await handleProject(["add", "alpha", fix.dir("a")], { json: true });
    for (const flag of ["--dry-run", "--prefix", "--force"]) {
      await expectThrowCode(() => handleProject(["remove", "alpha", flag], { json: false }), "USAGE");
      await expectThrowCode(() => handleProject(["list", flag], { json: false }), "USAGE");
      await expectThrowCode(
        () => handleProject(["add", "beta", fix.dir("b"), flag], { json: false }),
        "USAGE",
      );
    }
    // alpha is still registered: none of the rejected commands ran.
    expect(registryRaw(fix).map((p) => p.id)).toEqual(["alpha"]);
  });
});

describe("yaco project — --json envelope (subprocess)", () => {
  function runYaco(args: string[], env: Record<string, string>) {
    const r = runCli(args, { env: { ...process.env, NO_COLOR: "1", ...env } });
    return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", status: r.status ?? -1 };
  }

  it("list success envelope on stdout, exit 0", async () => {
    const fix = fixture();
    const path = fix.dir("alpha");
    runYaco(["project", "add", "alpha", path, "--json"], { YACO_HOME: fix.yacoHome });
    const r = runYaco(["project", "list", "--json"], { YACO_HOME: fix.yacoHome });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    const parsed = JSON.parse(r.stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.projects).toEqual([{ name: "alpha", path }]);
    expect(parsed.data.projectsFile).toBe(join(fix.yacoHome, "projects.json"));
  });

  it("duplicate add failure envelope on stderr: CONFLICT -> exit 1", async () => {
    const fix = fixture();
    const path = fix.dir("alpha");
    runYaco(["project", "add", "alpha", path, "--json"], { YACO_HOME: fix.yacoHome });
    const r = runYaco(["project", "add", "alpha", path, "--json"], { YACO_HOME: fix.yacoHome });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    const parsed = JSON.parse(r.stderr);
    expect(parsed.ok).toBe(false);
    expect(parsed.error.code).toBe("CONFLICT");
  });

  it("remove missing failure envelope on stderr: NOT_FOUND -> exit 1", async () => {
    const fix = fixture();
    const r = runYaco(["project", "remove", "ghost", "--json"], { YACO_HOME: fix.yacoHome });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    const parsed = JSON.parse(r.stderr);
    expect(parsed.error.code).toBe("NOT_FOUND");
  });
});
