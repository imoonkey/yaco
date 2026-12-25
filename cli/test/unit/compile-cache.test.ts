/** The launcher keeps the compiled bundles under `$YACO_HOME`: hooks start the command at
 *  each event, and most of its start time is the compile. */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../helpers/cli-process.ts";

let root: string;
let home: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yaco-compile-cache-"));
  home = join(root, ".yaco");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const run = (args: string[]) => runCli(args, { env: { ...process.env, HOME: root, YACO_HOME: home }, input: "{" });
const cached = (): string[] =>
  readdirSync(join(home, "cache", "compile"), { recursive: true, encoding: "utf-8" })
    .map((name) => join(home, "cache", "compile", name))
    .filter((path) => statSync(path).isFile());

describe("compile cache of the launcher", () => {
  it.each([["a hook", ["agent", "hook-event", "Stop"]], ["another command", ["--help"]]])(
    "is written by %s, and used by the next one", (_, args) => {
      mkdirSync(home);
      expect(run(args).status).toBe(0);
      const files = cached();
      expect(files.length).toBeGreaterThan(0);
      const written = files.map((path) => statSync(path).mtimeMs);

      expect(run(args).status).toBe(0);
      expect(cached()).toEqual(files);
      expect(files.map((path) => statSync(path).mtimeMs)).toEqual(written);
    },
  );

  it("loses the entries of older builds at an install", () => {
    const old = join(home, "cache", "compile", "v1", "old");
    mkdirSync(old, { recursive: true });
    const flags = ["--skip-hooks", "--skip-links", "--skip-doctor", "--no-registry", "--cli-only"];
    expect(run(["install", ...flags, "--dry-run"]).status).toBe(0);
    expect(existsSync(old)).toBe(true);
    expect(run(["install", ...flags]).status).toBe(0);
    expect(existsSync(old)).toBe(false);
    expect(run(["--help"]).status).toBe(0);
    expect(cached().length).toBeGreaterThan(0);
  });

  it("does not create a YACO home", () => {
    expect(run(["--help"]).status).toBe(0);
    expect(existsSync(home)).toBe(false);
  });
});
