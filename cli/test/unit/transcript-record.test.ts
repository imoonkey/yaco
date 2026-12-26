/** All of a text that a page of the chat has cut. */

import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionState } from "../../src/lib/core/agent/model.ts";
import { readChatPage, readChatText, type ChatTextPart } from "../../src/lib/core/agent/providers/transcript.ts";
import { encodeClaudeCwd } from "../../src/lib/core/project/encode.ts";

const CWD = "/work/demo";
const ID = "11111111-2222-3333-4444-555555555555";
const LONG = Array.from({ length: 2000 }, (_, i) => `row ${i}`).join("\n");
const session: SessionState = { handle: "demo", provider: "claude", sessionPath: CWD, pid: 1, sessionId: ID, status: "idle", createdAt: "2026-12-20T00:00:00Z" };

let home: string;
let previousHome: string | undefined;
beforeEach(() => {
  previousHome = process.env.HOME;
  process.env.HOME = home = mkdtempSync(join(tmpdir(), "yaco-text-"));
  const folder = join(home, ".claude", "projects", encodeClaudeCwd(CWD));
  const records = (isSidechain: boolean) => [
    { type: "assistant", isSidechain, message: { content: [{ type: "text", text: "I write" }, { type: "tool_use", id: "a", name: "Bash", input: { command: LONG } }] } },
    { type: "user", isSidechain, message: { content: [{ type: "tool_result", tool_use_id: "a", content: `out\n${LONG}` }] }, toolUseResult: { type: "create", content: LONG } },
  ].map((record) => `${JSON.stringify(record)}\n`).join("");
  mkdirSync(join(folder, ID, "subagents"), { recursive: true });
  writeFileSync(join(folder, `${ID}.jsonl`), records(false));
  writeFileSync(join(folder, ID, "subagents", "agent-s1.jsonl"), records(true));
  writeFileSync(join(folder, ID, "subagents", "agent-s1.meta.json"), JSON.stringify({ description: "Look" }));
});
afterEach(() => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
});

const text = async (key: string, part: ChatTextPart, { logId = ID, agent }: { logId?: string; agent?: string } = {}) => {
  const [offset, index] = key.split(":").map(Number) as [number, number];
  const read = await readChatText(session, { logId, offset, index, part, agent });
  return read.ok ? read.value : read.code;
};

it.each([undefined, "s1"])("gives the input, the output and the diff of a call, in the log of %s", async (agent) => {
  const page = await readChatPage(session, undefined, undefined, agent);
  if (!page.ok) throw new Error(page.message);
  const [, call, result] = page.value.items;
  expect([call, result, result?.kind === "tool_result" && result.diff]).toMatchObject([{ isCut: true }, { isCut: true }, { isCut: true }]);
  const ref = { logId: page.value.logId!, agent };
  expect(await text(call!.key, "input", ref)).toBe(LONG);
  expect(await text(result!.key, "text", ref)).toBe(`out\n${LONG}`);
  expect(await text(result!.key, "diff", ref)).toBe(LONG.replace(/^/gm, "+"));
  // The next page is cut as before.
  expect(await readChatPage(session, undefined, undefined, agent)).toEqual(page);
});

it("gives nothing else", async () => {
  const page = await readChatPage(session);
  if (!page.ok) throw new Error(page.message);
  const [said, call, result] = page.value.items;
  expect(await text(said!.key, "text")).toBeNull();
  expect(await text(call!.key, "diff")).toBeNull();
  expect(await text(result!.key, "input")).toBeNull();
  expect(await text(`${Number.parseInt(result!.key, 10) + 1}:0`, "text")).toBeNull();
  expect(await text(result!.key, "text", { logId: "another-log" })).toBeNull();
  expect(await text(result!.key, "text", { agent: "s2" })).toBeNull();
  expect(await text(result!.key, "text", { agent: "../../other" })).toBeNull();
});
