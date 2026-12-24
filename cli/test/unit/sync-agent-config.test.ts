/** The skills mirror is equal to its source after each change, and does not touch an equal file. */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

let root: string;
const source = (name = "") => join(root, "agent-config/global", name);
const mirror = (name = "") => join(root, "cli/agent-config/global", name);
const write = (path: string, text: string): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const sync = (): void => { execFileSync(process.execPath, [join(root, "cli/scripts/sync.mjs")], { stdio: "pipe" }); };
const files = (dir: string): Record<string, string> =>
  Object.fromEntries(readdirSync(dir, { recursive: true, encoding: "utf-8" }).sort()
    .filter((name) => statSync(join(dir, name)).isFile())
    .map((name) => [name, readFileSync(join(dir, name), "utf-8")]));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yaco-mirror-"));
  mkdirSync(join(root, "cli/scripts"), { recursive: true });
  cpSync(fileURLToPath(new URL("../../scripts/sync-agent-config.mjs", import.meta.url)), join(root, "cli/scripts/sync.mjs"));
  write(source("CLAUDE.md"), "rules");
  write(source("skills/a/SKILL.md"), "a");
  write(source("skills/b/scripts/run.sh"), "b");
  sync();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it.each([
  ["a changed file", () => write(source("CLAUDE.md"), "new")],
  ["a deleted skill", () => rmSync(source("skills/b"), { recursive: true })],
  ["a file that becomes a folder", () => { rmSync(source("CLAUDE.md")); write(source("CLAUDE.md/x"), "x"); }],
  ["a folder that becomes a file", () => { rmSync(source("skills/b"), { recursive: true }); write(source("skills/b"), "file"); }],
])("follows %s", (_what, change) => {
  change();
  sync();
  expect(files(mirror())).toEqual(files(source()));
});

it("leaves an equal file as it is", () => {
  const before = statSync(mirror("CLAUDE.md"), { bigint: true });
  sync();
  const after = statSync(mirror("CLAUDE.md"), { bigint: true });
  expect([after.ino, after.ctimeNs]).toEqual([before.ino, before.ctimeNs]);
});
