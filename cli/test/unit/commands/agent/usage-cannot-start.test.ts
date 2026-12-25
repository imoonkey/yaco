/** A provider CLI that does not start gives an error that says why. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readUsage } from "../../../../src/lib/core/agent/providers/usage.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "usage-cannot-start-"));
  for (const name of ["PATH", "HOME", "YACO_HOME", "CODEX_HOME"]) vi.stubEnv(name, dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const errorOf = async () => (await readUsage(["codex"], { fresh: true }))[0]!.error;

it("not on PATH", async () => {
  expect(await errorOf()).toEqual({ code: "ENV", message: "codex CLI not found on PATH" });
});

it("there, but not executable", async () => {
  writeFileSync(join(dir, "codex"), "", { mode: 0o644 });
  expect(await errorOf()).toEqual({ code: "ENV", message: expect.stringMatching(/^could not start the codex CLI: .*EACCES/) });
});
