/** The id of a Claude session, from the files that Claude keeps for each process. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveSessionId } from "../../../../src/lib/core/agent/session-id.ts";

let home: string;
const put = (name: string, text: string) => writeFileSync(join(home, ".claude", "sessions", name), text);
const idOf = (pid: number) => resolveSessionId(pid, "claude")?.sessionId ?? null;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "claude-session-file-"));
  mkdirSync(join(home, ".claude", "sessions"), { recursive: true });
  vi.stubEnv("HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("reads the file with the name of the process first", () => {
  put("1.json", JSON.stringify({ pid: 7, sessionId: "other" }));
  put("7.json", JSON.stringify({ pid: 7, sessionId: "own" }));
  expect(idOf(7)).toBe("own");
});

it("finds the process in a file with another name, behind damaged and foreign ones", () => {
  put("7.json", "{ half");
  put("a.json", "null");
  put("b.json", JSON.stringify({ pid: 8, sessionId: "foreign" }));
  put("c.json", JSON.stringify({ pid: 7 }));
  put("d.txt", JSON.stringify({ pid: 7, sessionId: "no json file" }));
  put("e.json", JSON.stringify({ pid: 7, sessionId: "found" }));
  expect(idOf(7)).toBe("found");
});

it("gives nothing without a file or without the folder", () => {
  expect(idOf(7)).toBeNull();
  rmSync(join(home, ".claude"), { recursive: true });
  expect(idOf(7)).toBeNull();
});
