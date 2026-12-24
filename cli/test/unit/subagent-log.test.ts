/** The log of a subagent: found by the id of a page, and only when it is of the session. */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SessionState } from "../../src/lib/core/agent/model.ts";
import { readChatPage, readSubagentSteps, type ChatCursor } from "../../src/lib/core/agent/providers/transcript.ts";
import { encodeClaudeCwd } from "../../src/lib/core/project/encode.ts";

const CWD = "/work/demo";
const TS = "2026-12-20T10:00:00.000Z";
let home: string;
let previousHome: string | undefined;
let run = 0;
/** What is found is kept for the life of the process, so each test has its own ids. */
let main: string;
let child: string;

beforeEach(() => {
  previousHome = process.env.HOME;
  home = mkdtempSync(join(tmpdir(), "yaco-subagent-"));
  process.env.HOME = home;
  run++;
  main = `11111111-2222-3333-4444-${String(run).padStart(12, "0")}`;
  child = `99999999-2222-3333-4444-${String(run).padStart(12, "0")}`;
});
afterEach(() => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
});

const session = (provider: string, sessionId = main): SessionState => ({
  handle: "demo", provider, sessionPath: CWD, pid: 1, sessionId, status: "idle", createdAt: "2026-12-20T00:00:00Z",
});
const lines = (records: object[]) => records.map((record) => `${JSON.stringify(record)}\n`).join("");
function put(path: string, records: object[]): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines(records));
  return path;
}
const read = (target: SessionState, agent: string, cursor?: ChatCursor) => readChatPage(target, cursor, undefined, agent);
async function page(target: SessionState, agent: string, cursor?: ChatCursor) {
  const result = await read(target, agent, cursor);
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
  return result.value;
}
const texts = (items: object[]) => items.flatMap((item) => ("text" in item ? [item.text] : []));

const claudeFolder = (id: string) => join(home, ".claude", "projects", encodeClaudeCwd(CWD), id);
const claudeText = (type: "user" | "assistant", text: string) =>
  ({ isSidechain: true, type, uuid: text, timestamp: TS, message: { content: type === "user" ? text : [{ type: "text", text }] } });
const claudeRun = (command: string) =>
  ({ isSidechain: true, type: "assistant", uuid: command, timestamp: TS, message: { content: [{ type: "tool_use", id: command, name: "Bash", input: { command } }] } });
function claudeAgent(id: string, callId: string, records: object[], owner = main): string {
  const folder = join(claudeFolder(owner), "subagents");
  put(join(folder, `agent-${id}.meta.json`), []);
  writeFileSync(join(folder, `agent-${id}.meta.json`), JSON.stringify({ agentType: "Explore", description: "Look at it", toolUseId: callId }));
  return put(join(folder, `agent-${id}.jsonl`), records);
}

const codexPath = (id: string) => join(home, ".codex", "sessions", "2026", "12", "20", `rollout-2026-12-20T10-00-00-${id}.jsonl`);
const codexText = (ordinal: number, text: string) => ({
  timestamp: TS, ordinal, type: "event_msg", payload: { type: "item_completed", item: { type: "AgentMessage", id: text, content: [{ type: "Text", text }] } },
});
function codexAgent(id: string, records: object[], { parent = main, start }: { parent?: string; start?: number } = {}): string {
  const payload = {
    id, session_id: parent, parent_thread_id: parent, subagent_history_start_ordinal: start,
    source: { subagent: { thread_spawn: { parent_thread_id: parent, depth: 1, agent_path: "/root/walls", agent_role: null } } },
  };
  return put(codexPath(id), [{ timestamp: TS, ordinal: 0, type: "session_meta", payload }, ...records]);
}

describe("the transcript of a subagent", () => {
  it("claude: by its own id and by the call that started it", async () => {
    claudeAgent("a1", "toolu_1", [claudeText("user", "Go."), claudeText("assistant", "Done.")]);
    claudeAgent("a2", "toolu_2", [claudeText("user", "Other.")]);
    for (const id of ["a1", "toolu_1"]) {
      const { items, subagent, start } = await page(session("claude"), id);
      expect(texts(items)).toEqual(["Go.", "Done."]);
      expect(subagent).toEqual({ name: "Look at it", role: "Explore", callId: "toolu_1" });
      expect(start).toBe(0);
    }
  });

  it("codex: without the copy of its parent, in each kind of page", async () => {
    codexAgent(child, [codexText(1, "of the parent"), ...Array.from({ length: 100 }, (_, i) => codexText(i + 2, `own ${i}`))], { start: 2 });
    const newest = await page(session("codex"), child);
    expect(newest.subagent).toEqual({ name: "walls" });
    expect(newest.items).toHaveLength(60);
    const older = await page(session("codex"), child, { before: newest.start });
    expect(older.start).toBe(0);
    expect(texts([...older.items, ...newest.items])).toEqual(Array.from({ length: 100 }, (_, i) => `own ${i}`));
    appendFileSync(codexPath(child), lines([codexText(200, "more")]));
    expect(texts((await page(session("codex"), child, { after: newest.end })).items)).toEqual(["more"]);
  });
});

describe("an id that is no subagent of the session is not found", () => {
  const isMissing = async (target: SessionState, id: string) => {
    expect(await read(target, id)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await readSubagentSteps(target, [id])).toEqual({});
  };

  it("claude: another session, a path, and nothing", async () => {
    claudeAgent("a1", "toolu_1", [claudeText("assistant", "secret")], "other-session");
    put(`${claudeFolder("other-session")}.jsonl`, [claudeText("assistant", "secret")]);
    claudeAgent("a3", "toolu_3", []);
    for (const id of ["a1", "toolu_1", "../../other-session/subagents/agent-a1", "x/../../../other-session", "", ".", "a3.meta", "a3\0", "x".repeat(200)]) {
      await isMissing(session("claude"), id);
    }
  });

  it("codex: a session, a subagent of another one, a part of an id", async () => {
    codexAgent(child, [codexText(1, "secret")], { parent: "other" });
    put(codexPath(main), [{ ordinal: 0, type: "session_meta", payload: { id: main, session_id: main, source: "cli" } }, codexText(1, "main")]);
    for (const id of [child, main, "rollout", "2026", `../20/rollout-2026-12-20T10-00-00-${child}`]) await isMissing(session("codex"), id);
  });
});

describe("the last step", () => {
  it("is the newest call or text, and follows the log", async () => {
    const log = claudeAgent("a1", "toolu_1", [claudeText("user", "Go."), claudeRun("ls")]);
    const steps = () => readSubagentSteps(session("claude"), ["toolu_1", "a9"]);
    expect(await steps()).toEqual({ toolu_1: "Bash ls" });
    appendFileSync(log, lines([{ type: "user", isSidechain: true, message: { content: [{ type: "tool_result", tool_use_id: "ls", content: "ok" }] } }]));
    expect(await steps()).toEqual({ toolu_1: "Bash ls" });
    const next = lines([claudeRun("make")]);
    appendFileSync(log, next.slice(0, 40));
    expect(await steps()).toEqual({ toolu_1: "Bash ls" });
    appendFileSync(log, next.slice(40));
    expect(await steps()).toEqual({ toolu_1: "Bash make" });
  });

  it("a log that cannot be read does not hide the others", async () => {
    codexAgent(child, [codexText(1, "I look.")]);
    const broken = child.replace(/^9/, "8");
    writeFileSync(codexPath(broken), '{"ordinal":0,"type":"sess');
    expect(await readSubagentSteps(session("codex"), [broken, child])).toEqual({ [child]: "I look." });
  });

  it("codex: nothing of the parent", async () => {
    codexAgent(child, [codexText(1, "of the parent")], { start: 2 });
    expect(await readSubagentSteps(session("codex"), [child])).toEqual({});
    appendFileSync(codexPath(child), lines([codexText(2, "I look.\nMore.")]));
    expect(await readSubagentSteps(session("codex"), [child])).toEqual({ [child]: "I look." });
  });
});
