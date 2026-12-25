/** The writers of the project registry: what they accept, and that none of two changes at
 *  the same time is lost. */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { projectsRegistryPath, readProjects } from "../../../../src/lib/core/paths/index.ts";
import { addProject, removeProject, reorderProjects, updateProjects } from "../../../../src/lib/core/project/registry.ts";

const root = mkdtempSync(join(tmpdir(), "yaco-registry-"));
const realDir = (name: string): string => {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
};
const names = () => readProjects().map((p) => p.name);

beforeEach(() => {
  vi.stubEnv("YACO_HOME", mkdtempSync(join(root, "home-")));
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("changes at the same time", () => {
  it("keeps what each process adds and removes", async () => {
    const module = new URL("../../../../src/lib/core/project/registry.ts", import.meta.url).href;
    addProject({ name: "old", path: realDir("old") });
    const run = (code: string) => promisify(execFile)(process.execPath, ["--input-type=module", "-e", `
      const { addProject, removeProject } = await import(${JSON.stringify(module)});
      ${code}`]);
    const added = Array.from({ length: 6 }, (_, n) => [`p${n}-a`, `p${n}-b`, `p${n}-c`]);
    await Promise.all([
      ...added.map((group) => run(group.map((name) => `addProject({ name: "${name}", path: ${JSON.stringify(realDir(name))} });`).join("\n"))),
      run(`removeProject("old");`),
    ]);
    expect(names().sort()).toEqual(added.flat().sort());
    expect(existsSync(`${projectsRegistryPath()}.lock.d`)).toBe(false);
  }, 20_000);
});

describe("the file", () => {
  it("is replaced as a whole, and no temporary file stays", () => {
    addProject({ name: "a", path: realDir("a") });
    const before = statSync(projectsRegistryPath()).ino;
    addProject({ name: "b", path: realDir("b") });
    expect(statSync(projectsRegistryPath()).ino).not.toBe(before);
    expect(readdirSync(process.env["YACO_HOME"]!)).toEqual(["last-good", "projects.json"]);
  });
  it("keeps its mode; a link stays a link, and the lock is at its target", () => {
    const target = join(realDir("dotfiles"), "projects.json");
    writeFileSync(target, "[]");
    chmodSync(target, 0o600);
    symlinkSync(target, projectsRegistryPath());
    updateProjects((projects) => {
      expect(existsSync(`${target}.lock.d`)).toBe(true);
      return [...projects, { name: "a", path: "/a" }];
    });
    expect(lstatSync(projectsRegistryPath()).isSymbolicLink()).toBe(true);
    expect(statSync(target).mode & 0o777).toBe(0o600);
    expect(names()).toEqual(["a"]);
  });
  it.skipIf(process.getuid?.() === 0)("a link into a closed directory stops the change (ENV)", () => {
    const dir = realDir("closed");
    writeFileSync(join(dir, "projects.json"), "[]");
    symlinkSync(join(dir, "projects.json"), projectsRegistryPath());
    chmodSync(dir, 0o000);
    try {
      expect(() => addProject({ name: "a", path: realDir("a") })).toThrow(expect.objectContaining({ code: "ENV" }));
      expect(lstatSync(projectsRegistryPath()).isSymbolicLink()).toBe(true);
    } finally {
      chmodSync(dir, 0o700);
    }
  });
  it("stays as it is when it cannot be read (ENV)", () => {
    writeFileSync(projectsRegistryPath(), "[{");
    expect(() => addProject({ name: "a", path: realDir("a") })).toThrow(expect.objectContaining({ code: "ENV" }));
    expect(readFileSync(projectsRegistryPath(), "utf-8")).toBe("[{");
  });
});

describe("reorderProjects", () => {
  beforeEach(() => {
    for (const name of ["a", "b", "c"]) addProject({ name, path: realDir(name) });
  });
  it("puts them in the order of the names", () => {
    expect(reorderProjects(["c", "a", "b"]).map((p) => p.name)).toEqual(["c", "a", "b"]);
    expect(names()).toEqual(["c", "a", "b"]);
  });
  it.each([[["a", "b"]], [["a", "b", "b"]], [["a", "b", "ghost"]], [["a", "b", "c", "a"]]])("refuses %j and writes nothing", (order) => {
    expect(() => reorderProjects(order)).toThrow(expect.objectContaining({ code: "INVALID" }));
    expect(names()).toEqual(["a", "b", "c"]);
  });
  it("refuses a list that has a name two times (CONFLICT)", () => {
    writeFileSync(projectsRegistryPath(), JSON.stringify([{ id: "a", path: "/x" }, { id: "a", path: "/y" }]));
    expect(() => reorderProjects(["a", "a"])).toThrow(expect.objectContaining({ code: "CONFLICT" }));
    expect(() => reorderProjects(["a"])).toThrow(expect.objectContaining({ code: "INVALID" }));
  });
});

describe("addProject and removeProject", () => {
  it("add registers a name -> absolute existing directory", () => {
    const dir = realDir("alpha");
    expect(addProject({ name: "alpha", path: dir })).toEqual({ name: "alpha", path: dir });
    expect(readProjects()).toEqual([{ name: "alpha", path: dir }]);
  });

  it("add rejects a non URL-safe name (INVALID)", () => {
    const dir = realDir("alpha");
    expect(() => addProject({ name: "bad name", path: dir })).toThrow(
      expect.objectContaining({ code: "INVALID" }),
    );
  });

  it("add rejects a non-absolute path (INVALID)", () => {
    expect(() => addProject({ name: "alpha", path: "relative/dir" })).toThrow(
      expect.objectContaining({ code: "INVALID" }),
    );
  });

  it("add rejects a non-existent directory (INVALID)", () => {
    expect(() => addProject({ name: "alpha", path: join(root, "missing") })).toThrow(
      expect.objectContaining({ code: "INVALID" }),
    );
  });

  it("add rejects a duplicate name (CONFLICT)", () => {
    addProject({ name: "alpha", path: realDir("a") });
    const dirB = realDir("b");
    expect(() => addProject({ name: "alpha", path: dirB })).toThrow(
      expect.objectContaining({ code: "CONFLICT" }),
    );
  });

  it("add rejects a duplicate normalized path (CONFLICT)", () => {
    const dir = realDir("alpha");
    addProject({ name: "alpha", path: dir });
    expect(() => addProject({ name: "beta", path: dir + "/" })).toThrow(
      expect.objectContaining({ code: "CONFLICT" }),
    );
  });

  it("add rejects an equivalent absolute path with .. segments (CONFLICT)", () => {
    const dir = realDir("alpha");
    addProject({ name: "alpha", path: dir });
    expect(() => addProject({ name: "beta", path: `${dir}/../alpha` })).toThrow(
      expect.objectContaining({ code: "CONFLICT" }),
    );
  });

  it("add rejects the bare . and .. names (INVALID)", () => {
    const dir = realDir("alpha");
    expect(() => addProject({ name: ".", path: dir })).toThrow(
      expect.objectContaining({ code: "INVALID" }),
    );
    expect(() => addProject({ name: "..", path: dir })).toThrow(
      expect.objectContaining({ code: "INVALID" }),
    );
  });

  it("add rejects names with leading/trailing whitespace (INVALID, no mutation)", () => {
    const dir = realDir("alpha");
    expect(() => addProject({ name: " alpha ", path: dir })).toThrow(
      expect.objectContaining({ code: "INVALID" }),
    );
    expect(() => addProject({ name: "alpha ", path: dir })).toThrow(
      expect.objectContaining({ code: "INVALID" }),
    );
    expect(readProjects()).toEqual([]);
  });

  it("add is defensive against non-string name/path (INVALID, not a thrown 500)", () => {
    const dir = realDir("alpha");
    expect(() => addProject({ name: 123 as unknown as string, path: dir })).toThrow(
      expect.objectContaining({ code: "INVALID" }),
    );
    expect(() => addProject({ name: "alpha", path: 123 as unknown as string })).toThrow(
      expect.objectContaining({ code: "INVALID" }),
    );
  });

  it("remove removes by name", () => {
    const alpha = realDir("a");
    addProject({ name: "alpha", path: alpha });
    addProject({ name: "beta", path: realDir("b") });
    expect(removeProject("alpha")).toEqual({ name: "alpha", path: alpha });
    expect(readProjects().map((p) => p.name)).toEqual(["beta"]);
  });

  it("remove throws NOT_FOUND when the name is missing", () => {
    expect(() => removeProject("ghost")).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
  });
});

it.skipIf(!existsSync(root.toUpperCase()))("knows a folder also in another case, on a disk that ignores it", () => {
  const path = realDir("Folder");
  addProject({ name: "one", path: join(root, "folder") });
  expect(readProjects()).toEqual([{ name: "one", path }]);
  expect(() => addProject({ name: "two", path: join(root, "FOLDER") })).toThrow("already registered");
});
