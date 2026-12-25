import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureLine } from "../../../src/lib/core/ensure-line.ts";

/** A full disk: the file is opened, and so is empty, before the write fails. */
const disk = vi.hoisted(() => ({ isFull: false }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const writeFileSync = ((path: string, ...rest: [string]) => {
    if (!disk.isFull) return fs.writeFileSync(path, ...rest);
    fs.writeFileSync(path, "");
    throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  }) as typeof fs.writeFileSync;
  return { ...fs, writeFileSync };
});

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "yaco-ensure-line-")); });
afterEach(() => { disk.isFull = false; rmSync(dir, { recursive: true, force: true }); });

it("keeps the lines of the user when the disk is full", () => {
  const file = join(dir, "exclude");
  writeFileSync(file, "/private\n");
  disk.isFull = true;
  expect(() => ensureLine(file, "/new")).toThrow(expect.objectContaining({ code: "IO" }));
  expect(readFileSync(file, "utf-8")).toBe("/private\n");
  expect(readdirSync(dir)).toEqual(["exclude"]);
});
