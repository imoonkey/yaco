/** Which rollout gives the id of a new Codex session: one of the last seven days, made at its start. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveSessionId } from "../../../../src/lib/core/agent/session-id.ts";

const ID = "aaaaaaaa-0000-0000-0000-000000000001";
let home: string;
const month = (year = "2026", name = "06") => join(home, ".codex", "sessions", year, name);
const idAt = (createdMs: number) => resolveSessionId(0, "codex", createdMs)?.sessionId ?? null;

function putRollout(day: string): number {
  mkdirSync(join(month(), day), { recursive: true });
  const file = join(month(), day, `rollout-2026-06-${day}T00-00-00-${ID}.jsonl`);
  writeFileSync(file, "{}");
  return statSync(file).birthtimeMs;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "codex-rollout-walk-"));
  vi.stubEnv("HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("looks at the last seven days, beside other files", () => {
  const born = putRollout("02");
  for (const day of ["03", "04", "05", "06", "07", "08"]) mkdirSync(join(month(), day));
  writeFileSync(join(month(), "notes.txt"), "");
  writeFileSync(join(month(), "08", "notes.txt"), "");
  expect(idAt(born)).toBe(ID);
  mkdirSync(join(month(), "09"));
  expect(idAt(born)).toBeNull();
});

it("takes only a rollout that was made in the minute after the start", () => {
  const born = putRollout("01");
  expect(idAt(born - 59_000)).toBe(ID);
  expect(idAt(born - 61_000)).toBeNull();
  expect(idAt(born + 900)).toBe(ID);
  expect(idAt(born + 1_100)).toBeNull();
});
