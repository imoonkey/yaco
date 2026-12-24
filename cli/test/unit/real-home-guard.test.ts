import { mkdtempSync, openSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { takeViolations } from "../real-home-guard.setup.ts";

/** In a folder that does not exist, so that nothing is written without the guard. */
const inHome = (path: string): string => join(userInfo().homedir, path, "no-such-folder", "file");
const REFUSED = /real agent home/;

describe("the guard of the agent homes", () => {
  it("refuses each way to write, and remembers it", async () => {
    const target = inHome(".yaco");
    expect(() => writeFileSync(target, "")).toThrow(REFUSED);
    expect(() => writeFileSync(pathToFileURL(target), "")).toThrow(REFUSED);
    expect(() => openSync(target, "a")).toThrow(REFUSED);
    expect(() => renameSync(join(tmpdir(), "no-such-file"), target)).toThrow(REFUSED);
    await expect(writeFile(target, "")).rejects.toThrow(REFUSED);
    await expect(mkdir(target)).rejects.toThrow(REFUSED);
    expect(takeViolations()).toHaveLength(6);
  });

  it("knows the home of each provider, also when the test sets HOME", () => {
    const home = process.env["HOME"];
    process.env["HOME"] = tmpdir();
    try {
      for (const path of [".claude", ".codex", ".claude.json"]) {
        expect(() => writeFileSync(inHome(path), "")).toThrow(REFUSED);
      }
    } finally {
      process.env["HOME"] = home;
    }
    expect(takeViolations()).toHaveLength(3);
  });

  it("permits a read there, and a write in another place", () => {
    expect(() => openSync(inHome(".yaco"), "r")).toThrow("ENOENT");
    expect(() => writeFileSync(inHome(".yaco-other"), "")).toThrow("ENOENT");
    const own = mkdtempSync(join(tmpdir(), "yaco-guard-"));
    writeFileSync(join(own, "file"), "");
    expect(readdirSync(own)).toEqual(["file"]);
    rmSync(own, { recursive: true });
    expect(takeViolations()).toEqual([]);
  });

  it.fails("fails a test whose subject catches the error", () => {
    try { writeFileSync(inHome(".yaco"), ""); } catch { /* as a careless writer does */ }
  });
});
