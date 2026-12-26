/** Paging tests for `readChatPage`: byte ranges, joins, fallbacks, log lookup. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PENDING_SESSION_ID, type SessionState } from "../../src/lib/core/agent/model.ts";
import { listProviderIds } from "../../src/lib/core/agent/providers/index.ts";
import {
  readChatPage,
  type ChatCursor,
  type ChatItem,
  type ChatPage,
} from "../../src/lib/core/agent/providers/transcript.ts";
import { encodeClaudeCwd } from "../../src/lib/core/project/encode.ts";

const MB = 1024 * 1024;
const CWD = "/work/demo";
const SESSION_ID = "11111111-2222-3333-4444-555555555555";

let home: string;
let previousHome: string | undefined;
let log: string;

beforeEach(() => {
  previousHome = process.env.HOME;
  home = mkdtempSync(join(tmpdir(), "yaco-transcript-"));
  process.env.HOME = home;
  const dir = join(home, ".claude", "projects", encodeClaudeCwd(CWD));
  mkdirSync(dir, { recursive: true });
  log = join(dir, `${SESSION_ID}.jsonl`);
});

afterEach(() => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
});

function session(overrides: Partial<SessionState> = {}): SessionState {
  return {
    handle: "demo", provider: "claude", sessionPath: CWD, pid: 1, sessionId: SESSION_ID,
    status: "idle", createdAt: "2026-12-20T00:00:00Z", ...overrides,
  };
}

async function read(cursor?: ChatCursor, target = session()): Promise<ChatPage> {
  const result = await readChatPage(target, cursor);
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
  return result.value;
}

const user = (text: string): string => `${JSON.stringify({ type: "user", message: { content: text } })}\n`;
const noise = (bytes: number): string => `${JSON.stringify({ type: "api-request", blob: "n".repeat(bytes) })}\n`;
const texts = (items: ChatItem[]): string[] => items.map((i) => ("text" in i ? i.text : i.kind));

/** The reference answer: every line parsed in order, from byte 0. */
async function forwardParse(size: number): Promise<ChatItem[]> {
  expect(size).toBeLessThan(4 * MB);
  return (await read({ after: 0 })).items;
}

async function backwardPages(): Promise<ChatPage[]> {
  const pages = [await read()];
  while (pages[0]!.start > 0) {
    const older = await read({ before: pages[0]!.start });
    expect(older.end).toBe(pages[0]!.start);
    expect(older.start).toBeLessThan(older.end);
    pages.unshift(older);
  }
  return pages;
}

describe("backward pages", () => {
  it("join to exactly one full forward parse", async () => {
    // Record lengths from bytes to above one chunk, so records start, end and
    // span at every alignment; multibyte text puts code points on the seams.
    const lines = Array.from({ length: 400 }, (_, i) => {
      if (i % 90 === 0) return user(`${i} 大きい ${"漢😀".repeat(50_000)}`);
      if (i % 7 === 0) return noise((i * 37) % 9000);
      return user(`${i} ${"é漢😀".repeat((i * 13) % 700)}`);
    });
    const content = lines.join("");
    writeFileSync(log, content);

    const pages = await backwardPages();
    const joined = pages.flatMap((p) => p.items);
    expect(pages.length).toBeGreaterThan(3);
    expect(joined).toEqual(await forwardParse(Buffer.byteLength(content)));
    expect(new Set(joined.map((i) => i.key)).size).toBe(joined.length);
    expect(joined.some((i) => "text" in i && i.text.includes("\uFFFD"))).toBe(false);
  });

  it("stop at 60 items", async () => {
    writeFileSync(log, Array.from({ length: 150 }, (_, i) => user(`m${i}`)).join(""));
    const pages = await backwardPages();
    expect(pages.map((p) => p.items.length)).toEqual([30, 60, 60]);
    expect(texts(pages.at(-1)!.items).at(-1)).toBe("m149");
  });

  it("keep all items of one record on one page", async () => {
    const blocks = Array.from({ length: 70 }, (_, i) => ({ type: "text", text: `b${i}` }));
    writeFileSync(log, `${JSON.stringify({ type: "assistant", message: { content: blocks } })}\n`);
    const page = await read();
    expect(page.items.map((i) => i.key)).toEqual(blocks.map((_, i) => `0:${i}`));
  });

  it("stop after 8 MB of records without items, and continue from there", async () => {
    writeFileSync(log, user("first") + noise(MB).repeat(12) + user("last"));
    const tail = await read();
    expect(texts(tail.items)).toEqual(["last"]);
    expect(tail.end - tail.start).toBeLessThanOrEqual(8 * MB);
    expect(texts((await backwardPages()).flatMap((p) => p.items))).toEqual(["first", "last"]);
  });

  it("read a record larger than 8 MB to its start", async () => {
    const big = "漢".repeat(3.2 * MB);
    writeFileSync(log, user("first") + user(big) + user("last"));
    expect(texts((await read()).items)).toEqual(["last"]);
    const pages = await backwardPages();
    expect(texts(pages.flatMap((p) => p.items))).toEqual(["first", big, "last"]);
  });

  it("find a boundary exactly on a chunk edge", async () => {
    const last = user("x".repeat(256 * 1024 - user("").length));
    expect(last).toHaveLength(256 * 1024);
    writeFileSync(log, user("first") + last);
    expect((await read()).items.map((i) => i.key)).toEqual(["0:0", `${user("first").length}:0`]);
  });
});

describe("unusual logs", () => {
  it("a run of blank lines costs no parse and no item", async () => {
    writeFileSync(log, user("a") + "\n".repeat(MB / 2) + "\r\n".repeat(MB / 8) + user("b"));
    const parse = vi.spyOn(JSON, "parse");
    const [tail, all] = [await read(), await read({ after: 0 })];
    // Not one for each blank line.
    expect(parse.mock.calls.length).toBeLessThan(100);
    parse.mockRestore();
    expect(texts(tail.items)).toEqual(["a", "b"]);
    expect(all.items).toEqual(tail.items);
  });

  it("leading whitespace does not hide a record", async () => {
    writeFileSync(log, `${user("a")} ${user("b")}\t${user("c")}`);
    expect(texts((await read()).items)).toEqual(["a", "b", "c"]);
    expect((await read({ after: 0 })).items).toEqual((await read()).items);
  });

  it("a record with 130 000 blocks reads the same forward and backward", async () => {
    const content = Array.from({ length: 130_000 }, () => ({ type: "text", text: "x" }));
    writeFileSync(log, `${JSON.stringify({ type: "assistant", message: { content } })}\n`);
    const forward = await read({ after: 0 });
    expect(forward.items).toHaveLength(130_000);
    expect(forward).toEqual(await read());
  });
});

describe("partial last line", () => {
  it("is not consumed until its newline arrives", async () => {
    const [head, rest] = [user("done"), user("later 漢")];
    const partial = Buffer.from(rest).subarray(0, -5);
    writeFileSync(log, Buffer.concat([Buffer.from(head), partial]));

    const tail = await read();
    expect(tail).toMatchObject({ start: 0, end: head.length });
    expect(texts(tail.items)).toEqual(["done"]);
    expect(await read({ after: tail.end })).toMatchObject({ items: [], start: tail.end, end: tail.end });

    appendFileSync(log, Buffer.from(rest).subarray(-5));
    const next = await read({ after: tail.end });
    expect(texts(next.items)).toEqual(["later 漢"]);
    expect(next.start).toBe(tail.end);
  });

  it("alone in the log is an empty page at 0", async () => {
    writeFileSync(log, '{"type":"user"');
    expect(await read()).toEqual({ logId: SESSION_ID, items: [], start: 0, end: 0, context: { process: session().createdAt, compacting: false, place: null, background: null, running: null } });
    const compacting = session({ status: "processing", beforeCompact: { statusEnteredAt: "2026-12-20T00:00:00Z" } });
    expect((await read(undefined, compacting)).context.compacting).toBe(true);
    expect((await read(undefined, session({ status: "processing", compacting: true }))).context.compacting).toBe(true);
  });
});

describe("after", () => {
  it("returns only what was appended, with keys equal to a full read's", async () => {
    writeFileSync(log, user("a") + user("b"));
    const { end } = await read();
    appendFileSync(log, noise(10) + user("c"));
    const page = await read({ after: end });
    expect(page.start).toBe(end);
    expect(texts(page.items)).toEqual(["c"]);
    expect(page.items).toEqual((await read()).items.slice(-1));
  });

  it("falls back to the newest page past the end of the log", async () => {
    writeFileSync(log, user("a"));
    expect(await read({ after: 10_000 })).toEqual(await read());
  });

  it("falls back to the newest page when it is not a line boundary", async () => {
    writeFileSync(log, user("a") + user("b"));
    expect(await read({ after: 5 })).toEqual(await read());
  });

  it("gives all of an hour of work, with records on and over the edges of a read", async () => {
    writeFileSync(log, user("a"));
    const { end } = await read();
    const sizes = [MB, 10, 2.5 * MB, 100_000, 6 * MB, 1];
    appendFileSync(log, sizes.map((size, i) => user(`${i} 漢`) + noise(size)).join("") + user("last") + '{"type":"user"');
    const page = await read({ after: end });
    expect(page.start).toBe(end);
    expect(texts(page.items)).toEqual([...sizes.map((_, i) => `${i} 漢`), "last"]);
    expect((await read({ before: page.end })).items.at(-1)).toEqual(page.items.at(-1));
    expect(await read({ after: page.end })).toMatchObject({ items: [], start: page.end, end: page.end });
  });

  it("falls back to the newest page when more than 32 MB were appended", async () => {
    writeFileSync(log, user("a"));
    const { end } = await read();
    appendFileSync(log, Array.from({ length: 90 }, (_, i) => user(`${i}`) + noise(400_000)).join(""));
    const page = await read({ after: end });
    expect(page).toEqual(await read());
    expect(page.start).toBeGreaterThan(end);
  });
});

describe("a fallback page that covers the whole gap", () => {
  it("starts at `after`, so the caller may append it", async () => {
    writeFileSync(log, user("a"));
    const { end } = await read();
    appendFileSync(log, noise(33 * MB));
    expect(await read({ after: end })).toMatchObject({ start: 0 });
    writeFileSync(log, user("a") + user("x".repeat(33 * MB)));
    expect(await read({ after: end })).toMatchObject({ start: end, items: [{ kind: "user" }] });
    writeFileSync(log, user("x".repeat(33 * MB)));
    expect(await read({ after: 0 })).toMatchObject({ start: 0, items: [{ kind: "user" }] });
  });
});

describe("before", () => {
  it("0 is an empty page, and past the end is the newest page", async () => {
    writeFileSync(log, user("a") + user("b"));
    expect(await read({ before: 0 })).toMatchObject({ items: [], start: 0, end: 0 });
    expect(await read({ before: 10_000 })).toEqual({ ...(await read()), context: {} });
  });
});

describe("large pages", () => {
  const line = (provider: string, n: number) => (provider === "claude"
    ? user(`m${n}`)
    : `${JSON.stringify({ type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: `m${n}` }] } } })}\n`);

  it.each(["claude", "codex"])("join to what the small ones say, 1000 items each: %s", async (provider) => {
    const target = session({ provider });
    const dir = join(home, ".codex", "sessions", "2026", "12", "20");
    mkdirSync(dir, { recursive: true });
    const file = provider === "claude" ? log : join(dir, `rollout-2026-12-20T01-00-00-${SESSION_ID}.jsonl`);
    writeFileSync(file, Array.from({ length: 1500 }, (_, n) => line(provider, n)).join(""));
    const { start } = await read(undefined, target);
    const large = await read({ before: start, large: true }, target);
    const rest = await read({ before: large.start, large: true }, target);
    expect(large.items).toHaveLength(1000);
    expect([large.end, rest.end, rest.start]).toEqual([start, large.start, 0]);
    expect(texts([...rest.items, ...large.items])).toEqual(Array.from({ length: 1440 }, (_, n) => `m${n}`));
  });

  it.each([true, undefined] as const)("end at 4 MB of text, between two records, also with one that is larger (large: %s)", async (large) => {
    // Six bytes of JSON for each character: what counts is what is sent.
    const lines = Array.from({ length: 50 }, (_, n) => user(`${n} ${n === 30 ? "x".repeat(5 * MB) : "\u0001".repeat(50_000)}`));
    writeFileSync(log, lines.join(""));
    const pages: ChatPage[] = [];
    for (let before = statSync(log).size; before > 0; before = pages[0]!.start) {
      pages.unshift(await read({ before, large }));
      expect(pages[0]!.items.length).toBeGreaterThan(0);
      expect(pages[0]!.end).toBe(before);
    }
    const records = pages.map(({ items }) => items.map((item) => JSON.stringify(item).length));
    // Without its oldest record, no page has reached the limit.
    for (const [, ...rest] of records) expect(rest.reduce((sum, size) => sum + size, 0)).toBeLessThan(4 * MB);
    expect(texts(pages.flatMap(({ items }) => items)).map((text) => Number.parseInt(text, 10))).toEqual(lines.map((_, n) => n));
  });

  it("go on over 8 MB without items", async () => {
    writeFileSync(log, user("old") + noise(5 * MB) + noise(5 * MB) + user("new"));
    const { size } = statSync(log);
    expect(texts((await read({ before: size, large: true })).items)).toEqual(["old", "new"]);
  });
});

describe("log lookup", () => {
  const NO_LOG = { logId: null, items: [], start: 0, end: 0, context: {} };

  function writeRollout(day: string, name: string, ...messages: string[]): void {
    const dir = join(home, ".codex", "sessions", ...day.split("-"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${name}.jsonl`), messages.map((text) => `${JSON.stringify({
      type: "event_msg",
      payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text }] } },
    })}\n`).join(""));
  }

  it("answers an empty page while there is no log", async () => {
    expect(await read()).toEqual(NO_LOG);
    expect(await read({ after: 100 })).toEqual(NO_LOG);
    for (const provider of ["claude", "codex"]) {
      expect(await read(undefined, session({ provider, sessionId: PENDING_SESSION_ID }))).toEqual(NO_LOG);
    }
  });

  it("gives where the agent worked, seen from the folder of the session", async () => {
    const said = (cwd: string) => `${JSON.stringify({ type: "assistant", uuid: cwd, cwd, message: { content: [{ type: "text", text: "x" }] } })}\n`;
    writeFileSync(log, said(CWD) + said(`${CWD}/doc/a`) + said("/work/other") + user("hi"));
    expect((await read()).items.map((i) => i.folder)).toEqual([undefined, "doc/a", "../other", undefined]);
  });

  it("gives a Codex text the folder of the last command before it, over pages and polls", async () => {
    const codex = session({ provider: "codex" });
    const line = (item: object) => `${JSON.stringify({ type: "event_msg", payload: { type: "item_completed", item: { id: "i", ...item } } })}\n`;
    const run = (cwd: string) => line({ type: "CommandExecution", command: ["ls"], cwd: `file://${cwd}`, exit_code: 0 });
    const say = (text: string) => line({ type: "AgentMessage", content: [{ type: "Text", text }] });
    const name = `rollout-2026-12-14T01-00-00-${SESSION_ID}`;
    const dir = join(home, ".codex", "sessions", "2026", "12", "14");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${name}.jsonl`);
    writeFileSync(file, say("before") + run(`${CWD}/doc`) + Array.from({ length: 100 }, (_, n) => say(`m${n}`)).join(""));
    const newest = await read(undefined, codex);
    expect(newest.start).toBeGreaterThan(0);
    expect(new Set(newest.items.map((i) => i.folder))).toEqual(new Set(["doc"]));
    expect((await read({ before: newest.start }, codex)).items[0]).toMatchObject({ text: "before" });
    expect((await read({ before: newest.start }, codex)).items[0]!.folder).toBeUndefined();

    appendFileSync(file, say("poll"));
    const poll = await read({ after: newest.end }, codex);
    expect(poll.items).toMatchObject([{ text: "poll", folder: "doc" }]);
    appendFileSync(file, run(CWD) + say("back"));
    expect((await read({ after: poll.end }, codex)).items.at(-1)!.folder).toBeUndefined();
  });

  describe("the folder of a Codex text whose last command is far back", () => {
    const codex = session({ provider: "codex" });
    const line = (item: object) => `${JSON.stringify({ type: "event_msg", payload: { type: "item_completed", item: { id: "i", ...item } } })}\n`;
    const RUN = line({ type: "CommandExecution", command: ["ls"], cwd: `${CWD}/doc`, exit_code: 0 });
    const SAY = line({ type: "AgentMessage", content: [{ type: "Text", text: "x" }] });
    /** A record of `bytes` in all. */
    const filler = (bytes: number) => noise(bytes - noise(0).length);
    const write = (text: string): void => {
      const dir = join(home, ".codex", "sessions", "2026", "12", "14");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `rollout-2026-12-14T01-00-00-${SESSION_ID}.jsonl`), text);
    };
    const foldersOf = ({ items }: ChatPage) => items.filter((i) => i.kind === "assistant").map((i) => i.folder);

    it.each<[string, string, (string | null | undefined)[]]>([
      ["beyond the horizon", RUN + SAY + noise(MB).repeat(9) + SAY + SAY, [null, null]],
      ["within it, from text to text", RUN + SAY + noise(MB).repeat(4) + SAY + noise(MB).repeat(3) + SAY, ["doc", "doc", "doc"]],
      ["nowhere: that of the session", noise(MB).repeat(2) + SAY, [undefined]],
      ["behind more records than a call can have arguments", `${RUN}${"{}\n".repeat(180_000)}${SAY}`, ["doc"]],
    ])("%s", async (_name, text, expected) => {
      write(text);
      expect(foldersOf(await read(undefined, codex))).toEqual(expected);
    });

    it("exactly at the horizon: the same in a poll and in a page", async () => {
      const fill = filler(Math.floor((8 * MB) / 40)).repeat(39);
      const text = RUN + fill + filler(8 * MB - fill.length);
      write(text + SAY);
      expect(foldersOf(await read({ after: text.length }, codex))).toEqual([null]);
      expect(foldersOf(await read(undefined, codex))).toEqual([null]);
    });

    it.each<[string, string, string, string | null]>([
      ["many texts that look for a command", RUN + filler(1024).repeat(9000), SAY.repeat(3000), null],
      ["a run of blank lines", filler(300_000) + RUN + "\n".repeat(262_656) + "{}\n".repeat(8), SAY, "doc"],
    ])("reads each part of the log about once for %s", async (_name, older, texts, folder) => {
      // It names the folder of the session, so no other read looks for that.
      const turn = '{"type":"turn_context","timestamp":"2026-12-20T10:00:00.000Z","payload":{"cwd":"/w"}}\n';
      write(older + turn + texts);
      const handle = await open(log, "a");
      const reads = vi.spyOn(Object.getPrototypeOf(handle) as typeof handle, "read");
      await handle.close();
      try {
        const page = await read({ after: older.length }, codex);
        expect(new Set(foldersOf(page))).toEqual(new Set([folder]));
        const calls = reads.mock.calls as unknown as [Buffer, number, number][];
        const bytes = calls.reduce((sum, [, , length]) => sum + length, 0);
        expect(bytes).toBeLessThan(2.5 * page.end);
      } finally {
        reads.mockRestore();
      }
    });
  });

  describe("a log that is a tree", () => {
    const record = (uuid: string, parentUuid: string | null, type: string, extra: object): string =>
      `${JSON.stringify({ type, uuid, parentUuid, ...extra })}\n`;
    const ask = (uuid: string, parent: string | null, extra: object = {}) => record(uuid, parent, "user", { message: { content: uuid }, ...extra });
    const reply = (uuid: string, parent: string) => record(uuid, parent, "assistant", { message: { content: [{ type: "text", text: uuid }] } });
    const recap = (uuid: string, parent: string) => record(uuid, parent, "system", { subtype: "away_summary", content: uuid });
    const cron = (uuid: string, parent: string) => record(uuid, parent, "attachment", { attachment: { type: "session_cron_carry" } });
    const compaction = (uuid: string, parent: string) => record(uuid, null, "system", { subtype: "compact_boundary", logicalParentUuid: parent });
    const FIRST = { turnPosition: { promptIndex: 1, turnIndex: 1 } };
    const turns = (from: number, count: number, parent: string) => Array.from({ length: count }, (_, i) => {
      const n = from + i;
      return ask(`p${n}`, i === 0 ? parent : `a${n - 1}`) + reply(`a${n}`, `p${n}`);
    }).join("");
    /** Each item that leaves a branch, with the text of the item where the branch starts. */
    const left = (items: ChatItem[]) => items.flatMap((i) => (i.leaves === undefined ? []
      : [[texts([i])[0], texts([items.find((other) => other.key === `${i.leaves}:0`)!])[0]]]));

    it.each<[string, string, string[][]]>([
      ["a prompt that was corrected", ask("helo", "a0") + ask("hello", "a0") + reply("a", "hello"), [["hello", "helo"]]],
      ["two times", ask("h", "a0") + ask("he", "a0") + ask("hey", "a0"), [["he", "h"], ["hey", "he"]]],
      ["a message of an agent that was rewound", ask("m", "a0", { message: { content: '<yaco-message from="w">\nm\n</yaco-message>' } }) + ask("q", "a0"), [["q", "m"]]],
      ["a rewind of several turns", turns(1, 3, "a0") + ask("new", "a0"), [["new", "p1"]]],
      ["a recap after a prompt that was taken back, which stays", ask("p", "a0") + recap("r", "a0") + ask("q", "r"), [["r", "p"]]],
      ["a rewind that starts with a record without content", turns(1, 1, "a0") + cron("c", "a0") + ask("new", "c"), [["branch", "p1"]]],
      ["a /compact after a prompt that was taken back", ask("p", "a0") + compaction("c", "a0"), [["Conversation compacted", "p"]]],
      ["a rewind to the first prompt, which the log does not say", reply("a", "p0") + ask("again", "a", FIRST), [["again", "p0"]]],
      ["the first prompt, and then a /compact", ask("again", "a0", FIRST) + compaction("c", "a0"), [["again", "p0"], ["Conversation compacted", "again"]]],
    ])("says what is left: %s", async (_name, tail, expected) => {
      writeFileSync(log, ask("p0", null, FIRST) + reply("a0", "p0") + tail);
      expect(left((await read()).items)).toEqual(expected);
    });

    it("says what is left: a command before the first prompt", async () => {
      writeFileSync(log, recap("r", "x") + ask("command", "r") + ask("p0", "r", FIRST));
      expect(left((await read()).items)).toEqual([["p0", "command"]]);
    });

    it.each<[string, string]>([
      ["parallel tool results", ["t1", "t2"].map((t, i) => record(t, i ? "t1" : "a0", "assistant", { message: { content: [{ type: "tool_use", id: t, name: "Bash", input: {} }] } })).join("")
        + ["t1", "t2"].map((t) => record(`r${t}`, t, "user", { message: { content: [{ type: "tool_result", tool_use_id: t, content: "ok" }] } })).join("") + ask("next", "rt2")],
      ["two records after the same one, with no prompt between", recap("r", "a0") + ask("p", "a0")],
      ["a prompt after a recap that took the place of one", recap("r", "a0") + recap("s", "a0")],
      ["a prompt after one that is not in the log", ask("p", "gone")],
      ["a compaction in a row", ask("p", "a0") + compaction("c", "p")],
      ["a record of the first prompt that is not for a person", ask("m", "a0", { ...FIRST, isMeta: true }) + reply("b", "m")],
      ["messages that were queued in the first turn", ask("q", "a0", { turnPosition: { promptIndex: 1, turnIndex: 2 } })],
    ])("says nothing for %s", async (_name, tail) => {
      writeFileSync(log, ask("p0", null, FIRST) + reply("a0", "p0") + tail);
      expect(left((await read()).items)).toEqual([]);
    });

    it("says the same in each page and poll, however far back the branch starts", async () => {
      writeFileSync(log, turns(0, 40, "r") + turns(40, 80, "a39"));
      const { end } = await read();
      appendFileSync(log, turns(120, 45, "a39"));
      const all = await forwardParse(end);
      expect(left(all)).toEqual([["p120", "p40"]]);
      expect((await read({ after: end })).items).toEqual(all.filter((i) => Number.parseInt(i.key, 10) >= end));
      expect((await backwardPages()).flatMap((p) => p.items)).toEqual(all);
    });

    it("looks 8 MB back from the record, the same in each read", async () => {
      const q = ask("q", "a0");
      for (const [between, leaves] of [[7, 0], [9, undefined]] as const) {
        writeFileSync(log, ask("p", "a0") + noise(MB).repeat(between) + q);
        const poll = await read({ after: statSync(log).size - q.length });
        expect(texts(poll.items)).toEqual(["q"]);
        expect(poll.items[0]!.leaves).toBe(leaves);
        // The newest page has the records between the two.
        writeFileSync(log, ask("p", "a0") + noise(MB / 8).repeat(between * 8) + q);
        expect((await read()).items.at(-1)).toMatchObject({ text: "q" });
        expect((await read()).items.at(-1)!.leaves).toBe(leaves);
      }
    });
  });

  it("follows Codex to the segment that a rewind opens, under a new logId", async () => {
    const codex = session({ provider: "codex" });
    const first = `rollout-2026-12-14T01-00-00-${SESSION_ID}`;
    writeRollout("2026-12-14", first, "before the rewind");
    expect(await read(undefined, codex)).toMatchObject({ logId: first });

    const second = `rollout-2026-12-14T09-00-00-${SESSION_ID}_99999999-0000-7000-8000-000000000000`;
    writeRollout("2026-12-14", second, "after the rewind");
    const page = await read(undefined, codex);
    expect(page.logId).toBe(second);
    expect(texts(page.items)).toEqual(["after the rewind"]);
  });

  it("gives `onLog` the path, and reads what was appended while it waited", async () => {
    writeFileSync(log, user("one"));
    const paths: (string | null)[] = [];
    const page = await readChatPage(session(), undefined, async (path) => {
      paths.push(path);
      await new Promise((resolve) => setTimeout(resolve, 50));
      appendFileSync(log, user("two"));
    });
    expect(paths).toEqual([log]);
    expect(page.ok && texts(page.value.items)).toEqual(["one", "two"]);

    await readChatPage(session({ sessionId: PENDING_SESSION_ID }), undefined, async (path) => { paths.push(path); });
    expect(paths).toEqual([log, null]);
  });

  it("fails INVALID for a provider without a reader, and has one for every registered provider", async () => {
    expect(await readChatPage(session({ provider: "toString" }))).toMatchObject({ ok: false, code: "INVALID" });
    for (const provider of listProviderIds()) {
      expect(await read(undefined, session({ provider, sessionId: PENDING_SESSION_ID }))).toEqual(NO_LOG);
    }
  });

  it("fails IO when the log cannot be read", async () => {
    mkdirSync(log);
    expect(await readChatPage(session())).toMatchObject({ ok: false, code: "IO" });
  });
});
