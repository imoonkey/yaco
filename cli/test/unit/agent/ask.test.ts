import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ask, parseAsk } from "../../../src/commands/agent/ask.ts";
import { askFile, closeAsk, readAsks, type Ask } from "../../../src/lib/core/agent/asks.ts";
import { markAgentMessage } from "../../../src/lib/core/agent/agent-message.ts";
import { runHookEventForSession } from "../../../src/lib/core/agent/hook-event.ts";
import { readState } from "../../../src/lib/core/agent/session-state.ts";
import type { CallingAgent } from "../../../src/lib/core/agent/whoami.ts";

let home: string;
const AT = "2026-12-25T10:00:00.000Z";
const caller = (handle: string): CallingAgent => ({ handle, createdAt: AT, sessionId: `id-${handle}` });

function session(handle: string, extra: Record<string, unknown> = {}): void {
  writeFileSync(join(home, "sessions", `${handle}.json`), JSON.stringify({
    handle, provider: "claude", sessionPath: home, pid: process.pid, sessionId: `id-${handle}`, status: "processing", createdAt: AT, spawnedBy: "user:web", ...extra,
  }));
}

const MERGE = ["merge-12", "Merge pull request 12?", "--option", "Merge now", "--option", "Do not merge", "--else", "It stays open"];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "yaco-ask-"));
  vi.stubEnv("YACO_HOME", home);
  mkdirSync(join(home, "sessions"));
  session("lead");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("yaco agent ask", () => {
  it("files a question of the conversation, and the same id replaces it", async () => {
    await ask(MERGE, caller("lead"));
    const open = await ask(["merge-12", "Merge it today?", "--else", "It stays open"], caller("lead"));
    expect(open).toMatchObject([{ sessionId: "id-lead", id: "merge-12", question: "Merge it today?", options: [], otherwise: "It stays open" }]);
  });

  it("says in the label that an option is final", async () => {
    expect(parseAsk(["a", "Delete them?", "--final-option", "Delete", "--option", "Keep", "--else", "They stay"]))
      .toMatchObject({ options: [{ label: "Delete, final", final: true }, { label: "Keep" }] });
  });

  it("closes only its own question", async () => {
    session("other");
    await ask(MERGE, caller("lead"));
    expect(await ask(["merge-12", "--close"], caller("other"))).toEqual([]);
    expect(await ask([], caller("lead"))).toHaveLength(1);
    expect(await ask(["merge-12", "--close"], caller("lead"))).toEqual([]);
  });

  it("closes a damaged question too, but not as the version of a tap", async () => {
    await ask(MERGE, caller("lead"));
    const file = askFile("id-lead", "merge-12");
    writeFileSync(file, "{");
    expect(await closeAsk("id-lead", "merge-12", AT)).toBe(false);
    expect(existsSync(file)).toBe(true);
    expect(await ask(["merge-12", "--close"], caller("lead"))).toEqual([]);
    expect(existsSync(file)).toBe(false);
    expect(await closeAsk("id-lead", "merge-12")).toBe(false);
  });

  it("sends an agent of another agent to its parent", async () => {
    session("child", { spawnedBy: "agent", parentSession: "lead" });
    await expect(ask(MERGE, caller("child"))).rejects.toThrow("yaco agent send lead");
    expect(await readAsks()).toEqual([]);
  });

  it.each([null, "unknown"] as const)("refuses a caller that is no session (%s)", async (from) => {
    await expect(ask(MERGE, from)).rejects.toThrow("only an agent");
  });

  it("holds at most five, and still takes a new text for one of them", async () => {
    for (let i = 0; i < 5; i++) await ask([`q${i}`, "Which?", "--else", "none"], caller("lead"));
    await expect(ask(["q5", "Which?", "--else", "none"], caller("lead"))).rejects.toThrow("5 questions are open");
    expect(await ask(["q0", "What?", "--else", "none"], caller("lead"))).toHaveLength(5);
  });

  it.each([
    [["merge-12", "Merge?"], "else"],
    [["../x", "Merge?", "--else", "x"], "id"],
    [["a", "Merge\nit?", "--else", "x"], "one line"],
    [["a", "Merge \u202eit?", "--else", "x"], "hidden"],
    [["a", "x".repeat(201), "--else", "x"], "at most 200"],
    [["a", "Merge?", "--else", "x", "--option", "A", "--option", "A"], "the same"],
    [["a", "Merge?", "--else", "x", "--option", "1", "--option", "2", "--option", "3", "--option", "4"], "at most 3"],
    [["a", "--answer", "0"], "unknown flag"],
    [["a", "Merge", "it", "--else", "x"], "quotes"],
  ])("refuses %j", (argv, reason) => {
    expect(() => parseAsk(argv)).toThrow(reason);
  });
});

describe("the files", () => {
  const held = { sessionId: "s1", id: "a", at: AT, question: "Merge?", options: [], otherwise: "x" };

  const saveAsk = (ask: Ask) => {
    mkdirSync(join(home, "asks"), { recursive: true });
    writeFileSync(askFile(ask.sessionId, ask.id), JSON.stringify(ask));
  };

  it("does not close a newer version", async () => {
    saveAsk({ ...held, at: "2026-12-25T11:00:00.000Z" });
    expect(await closeAsk("s1", "a", AT)).toBe(false);
    expect(await readAsks("s1")).toHaveLength(1);
  });

  it("deletes a file of 30 days when a question is filed, but not that of a conversation that runs", async () => {
    const age = (sessionId: string, days: number) => {
      saveAsk({ ...held, sessionId });
      const then = new Date(Date.now() - days * 86_400_000);
      utimesSync(askFile(sessionId, "a"), then, then);
    };
    session("other");
    age("ended-long-ago", 31);
    age("ended", 29);
    age("id-other", 31);
    await ask(["b", "Which?", "--else", "none"], caller("lead"));
    expect(readdirSync(join(home, "asks")).sort()).toEqual(["ended.a.json", "id-lead.b.json", "id-other.a.json"]);
  });

  it("deletes nothing when it cannot read each session, and never a file that is no question", async () => {
    const then = new Date(Date.now() - 31 * 86_400_000);
    saveAsk({ ...held, sessionId: "ended" });
    writeFileSync(join(home, "asks", "README.md"), "x");
    for (const file of readdirSync(join(home, "asks"))) utimesSync(join(home, "asks", file), then, then);
    writeFileSync(join(home, "sessions", "damaged.json"), "{");
    await ask(["b", "Which?", "--else", "none"], caller("lead"));
    expect(existsSync(askFile("ended", "a"))).toBe(true);
    rmSync(join(home, "sessions", "damaged.json"));
    await ask(["b", "Which?", "--else", "none"], caller("lead"));
    expect(readdirSync(join(home, "asks")).sort()).toEqual(["README.md", "id-lead.b.json"]);
  });

  it("skips what it cannot read, names it, and shows the others", async () => {
    const skipped: string[] = [];
    saveAsk(held);
    mkdirSync(join(home, "asks", "s1.folder.json"));
    writeFileSync(join(home, "asks", "s1.half.json"), '{"sessionId":"s1"');
    expect(await readAsks(undefined, (path, reason) => skipped.push(`${path.replace(home, "")} ${reason}`))).toEqual([held]);
    expect(skipped.sort()).toEqual(["/asks/s1.folder.json EISDIR", "/asks/s1.half.json damaged"]);
  });

  it("leaves out a damaged file, and takes no path as a name", async () => {
    saveAsk(held);
    writeFileSync(join(home, "asks", "s1.b.json"), "{");
    expect(await readAsks()).toEqual([held]);
    expect(() => askFile("../s", "a")).toThrow();
    expect(existsSync(join(home, "asks", "s1.a.json"))).toBe(true);
  });
});

describe("a message of the user to the agent", () => {
  const QUOTE = "> Merge pull request 12?";
  const isOpenAfter = async (prompt: string, sessionId = "id-lead") => {
    await ask(MERGE, caller("lead"));
    await runHookEventForSession(readState("lead")!, "UserPromptSubmit", { session_id: sessionId, prompt });
    return (await readAsks("id-lead")).length === 1;
  };

  it.each([
    ["with the question and an answer", `${QUOTE}\nMy answer: yes, 但是明天`],
    ["with text before it, and the answer on more lines", `One thing first.\r\n${QUOTE}\r\nMy answer:\r\nyes\r\n> not this`],
    ["with an answer and no label", `${QUOTE}\nyes`],
  ])("%s closes it", async (_, prompt) => expect(await isOpenAfter(prompt)).toBe(false));

  it("closes only the answered one of two", async () => {
    await ask(MERGE, caller("lead"));
    await ask(["name", "Which name?", "--else", "none"], caller("lead"));
    await runHookEventForSession(readState("lead")!, "UserPromptSubmit", { session_id: "id-lead", prompt: `${QUOTE}\nMy answer: \n> Which name?\nMy answer: Ada` });
    expect((await readAsks("id-lead")).map(({ id }) => id)).toEqual(["merge-12"]);
  });

  it.each([
    ["without the question", "My answer: yes"],
    ["with no answer yet", `${QUOTE}\nMy answer: `],
    ["with another question", "> Merge pull request 12? Or 13?\nMy answer: 13"],
    ["of another agent", markAgentMessage({ from: "w-1", text: `${QUOTE}\nMy answer: yes` })],
  ])("%s leaves it open", async (_, prompt) => expect(await isOpenAfter(prompt)).toBe(true));

  it("leaves it open when a timer sent it: a session of a schedule with no message of the user can be closed", async () => {
    const prompt = `${QUOTE}\nMy answer: yes`;
    const log = join(home, "log.jsonl");
    writeFileSync(log, `${JSON.stringify({ type: "user", promptId: "A", promptSource: "system", message: { content: prompt } })}\n`);
    await ask(MERGE, caller("lead"));
    await runHookEventForSession(readState("lead")!, "UserPromptSubmit", { session_id: "id-lead", prompt, prompt_id: "A", transcript_path: log });
    expect(readState("lead")!.userAt).toBeUndefined();
    expect(await readAsks("id-lead")).toHaveLength(1);
  });

  it("leaves it open when it is the prompt of a schedule", async () => {
    session("lead", { spawnedBy: "schedule" });
    expect(await isOpenAfter(`${QUOTE}\nMy answer: yes`)).toBe(true);
    expect(readState("lead")!.userAt).toBeUndefined();
  });
});
