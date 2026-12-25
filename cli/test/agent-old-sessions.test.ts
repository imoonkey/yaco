/** End-to-end tests of how an agent finds and reads a session that has ended:
 *  `agent history` (dates, `--since`, `--grep`, `--all`) and `agent messages` by id or name. */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { encodeClaudeCwd } from "../src/lib/core/project/encode.ts";
import { runCli } from "./helpers/cli-process.ts";

const CHARGE = "aaaa1111-0000-4000-8000-000000000001";
const TWIN_A = "bbbb1111-0000-4000-8000-000000000002";
const TWIN_B = "bbbb2222-0000-4000-8000-000000000003";
const LIVE = "cccc1111-0000-4000-8000-000000000004";
const OTHER = "dddd1111-0000-4000-8000-000000000005";
const FAR = "ffff1111-0000-4000-8000-000000000007";
const INNER = "ffff2222-0000-4000-8000-000000000008";
const WORDS = "ffff6666-0000-4000-8000-000000000014";
const SPACED = "ffff4444-0000-4000-8000-000000000012";
const QUOTED = "ffff3333-0000-4000-8000-000000000011";
const CODEX = "eeee1111-0000-4000-8000-000000000006";

let home: string;
let shop: string;
let site: string;
let far: string;

type Row = [type: "user" | "assistant", content: unknown];
const text = (value: string) => [{ type: "text", text: value }];
const tool = (command: string) => [{ type: "tool_use", name: "Bash", input: { command } }];
const output = (value: string) => [{ type: "tool_result", content: value }];

function claude(cwd: string, id: string, day: string, title: string | null, rows: Row[]): void {
  const dir = join(home, ".claude", "projects", encodeClaudeCwd(cwd));
  mkdirSync(dir, { recursive: true });
  const lines: object[] = rows.map(([type, content], i) => ({
    type, cwd, sessionId: id, timestamp: `${day}T10:00:${String(i).padStart(2, "0")}.000Z`, message: { content },
  }));
  if (title) lines.push({ type: "custom-title", customTitle: title });
  writeFileSync(join(dir, `${id}.jsonl`), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
}

function codex(cwd: string, id: string, day: string): void {
  const dir = join(home, ".codex", "sessions", ...day.split("-"));
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `rollout-${day}T10-00-00-${id}.jsonl`);
  const item = (payload: object) => `${JSON.stringify({ timestamp: `${day}T10:00:00.000Z`, type: "response_item", payload })}\n`;
  writeFileSync(path,
    item({ type: "message", role: "user", content: [{ type: "input_text", text: "Why does the export stop?" }] })
    + item({ type: "function_call_output", output: "Error: ERR_GAP at row 5120" }));
  const db = new DatabaseSync(join(home, ".codex", "state_5.sqlite"));
  db.exec("CREATE TABLE threads (id TEXT, rollout_path TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, cwd TEXT, title TEXT, first_user_message TEXT, git_branch TEXT, archived INTEGER)");
  const at = Date.parse(`${day}T10:00:00Z`) / 1000;
  db.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, 'cli', ?, '', 'Why does the export stop?', 'main', 0)").run(id, path, at, at, cwd);
  db.close();
}

beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "yaco-old-")));
  shop = join(home, "shop");
  site = join(home, "site");
  far = join(home, "far");
  for (const dir of [shop, site, join(home, ".yaco", "sessions")]) mkdirSync(dir, { recursive: true });
  // No tmux session is there.
  mkdirSync(join(home, "bin"));
  writeFileSync(join(home, "bin", "tmux"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(home, "bin", "tmux"), 0o755);
  claude(shop, CHARGE, "2026-12-01", "ticket-4417", [
    ["user", "Read the ticket"],
    ["assistant", tool("cat ticket.md")],
    ["user", output("charged \"twice\" on mobile")],
    ["assistant", text("The client sends\nthe charge again. Err_Gap is not the cause.")],
    ["assistant", tool("git log # err_gap")],
  ]);
  claude(shop, TWIN_A, "2026-12-02", "twin", [["user", "First twin"]]);
  claude(shop, TWIN_B, "2026-12-03", "twin", [["user", "Second twin"]]);
  claude(shop, LIVE, "2026-12-05", null, [["user", "I live"]]);
  claude(site, OTHER, "2026-12-04", null, [["user", "Look at the logs"], ["assistant", text("Only ERR_GAP, 14 times.")]]);
  claude(join(far, "inner"), INNER, "2026-10-01", null, [["user", "Inside of far"]]);
  codex(shop, CODEX, "2026-11-20");
  writeFileSync(join(home, ".yaco", "sessions", "alive.json"), JSON.stringify({
    handle: "alive", provider: "claude", sessionPath: shop, pid: process.pid, sessionId: LIVE, status: "blocked",
    blockReason: "question", notice: "Which logo?", createdAt: new Date().toISOString(), statusEnteredAt: new Date().toISOString(),
  }));
  writeFileSync(join(home, ".yaco", "projects.json"), JSON.stringify([{ id: "shop", path: shop }, { id: "site", path: site }, { id: "far", path: far }, { id: "inner", path: join(far, "inner") }]));
});

afterAll(() => rmSync(home, { recursive: true, force: true }));

function run(...args: string[]) {
  const env = { HOME: home, YACO_HOME: join(home, ".yaco"), PATH: `${join(home, "bin")}:/usr/bin:/bin`, TMUX_TMPDIR: process.env["TMUX_TMPDIR"]! };
  const { status, stdout, stderr } = runCli(["agent", ...args], { cwd: shop, env, timeout: 5000 });
  return { status, stdout, stderr, lines: stdout.trimEnd().split("\n") };
}
const json = (...args: string[]) => JSON.parse(run(...args, "--json").stdout).data;
const ids = (...args: string[]): string[] => json(...args).rows.map((row: { sessionId: string }) => row.sessionId);

describe("agent messages of a session that has ended", () => {
  it.each([["its id", CHARGE], ["the start of its id", CHARGE.slice(0, 8)], ["its name", "ticket-4417"]])("takes %s", (_, name) => {
    expect(run("messages", name, "--index", "0").stdout).toBe("Read the ticket\n");
  });

  it("takes an id of another project and of Codex", () => {
    expect(run("messages", OTHER, "--index", "0").stdout).toBe("Look at the logs\n");
    expect(run("messages", CODEX.slice(0, 13), "--index", "0").stdout).toBe("Why does the export stop?\n");
  });

  it("takes the log written last when two folders have the id", () => {
    const written: [id: string, cwd: string, said: string, at: number][] = [
      ["abcd1111-0000-4000-8000-000000000009", join(home, "a"), "new", 2000], ["abcd1111-0000-4000-8000-000000000009", join(home, "b"), "old", 1000],
      ["abcd2222-0000-4000-8000-000000000010", join(home, "a"), "old", 1000], ["abcd2222-0000-4000-8000-000000000010", join(home, "b"), "new", 2000],
    ];
    for (const [id, cwd, said, at] of written) {
      claude(cwd, id, "2026-09-01", null, [["user", said]]);
      utimesSync(join(home, ".claude", "projects", encodeClaudeCwd(cwd), `${id}.jsonl`), at, at);
    }
    expect(run("messages", "abcd1111", "--index", "0").stdout).toBe("new\n");
    expect(run("messages", "abcd2222", "--index", "0").stdout).toBe("new\n");
  });

  it("prefers a live handle, and names the ids when a name fits more than one session", () => {
    expect(run("messages", "alive", "--index", "0").stdout).toBe("I live\n");
    const { status, stderr } = run("messages", "twin");
    expect(status).not.toBe(0);
    expect(stderr).toContain("CONFLICT");
    expect(stderr).toContain(TWIN_A);
    expect(stderr).toContain(TWIN_B);
  });

  it("takes a name with other characters than a handle", () => {
    claude(shop, SPACED, "2026-01-01", "Fix the v1.2 login", [["user", "Fix it"]]);
    expect(run("messages", "Fix the v1.2 login", "--index", "0").stdout).toBe("Fix it\n");
    expect(run("messages", "Fix the v9 login").status).toBe(2);
    rmSync(join(home, ".claude", "projects", encodeClaudeCwd(shop), `${SPACED}.jsonl`));
  });

  it("says where to look when no session has the name", () => {
    const { status, stderr } = run("messages", "nobody");
    expect(status).toBe(1);
    expect(stderr).toMatch(/NOT_FOUND.*"nobody".*yaco agent history/);
  });
});

describe("agent messages, the part that a reader wants", () => {
  it("--last counts the rows that --role and --type keep", () => {
    expect(json("messages", CHARGE, "--type", "text", "--last", "1").map((row: { index: number }) => row.index)).toEqual([3]);
    expect(json("messages", CHARGE, "--last=2").map((row: { index: number }) => row.index)).toEqual([3, 4]);
  });

  it("--type takes a list", () => {
    expect(json("messages", CHARGE, "--type", "text,tool_use").map((row: { index: number }) => row.index)).toEqual([0, 1, 3, 4]);
  });

  it("--full gives the complete text, with its lines, in both forms", () => {
    const said = "The client sends\nthe charge again. Err_Gap is not the cause.";
    expect(json("messages", CHARGE, "--type", "text", "--last", "1", "--full")).toEqual([
      { index: 3, role: "assistant", types: ["text"], chars: said.length, text: said },
    ]);
    expect(run("messages", CHARGE, "--type", "text", "--full").stdout).toBe(`[0] user text\nRead the ticket\n\n[3] assistant text\n${said}\n`);
  });

  it("--full and --preview exclude each other", () => {
    expect(run("messages", CHARGE, "--full", "--preview").status).toBe(2);
    expect(run("messages", CHARGE, "--last", "0").status).toBe(2);
  });
});

describe("agent history", () => {
  it("shows the time in UTC, the live handle, the name and the first prompt", () => {
    const { lines } = run("history");
    expect(lines[0]).toBe(`2026-12-05T10:00Z  claude  ${LIVE}  * alive  I live`);
    expect(lines).toContain(`2026-12-01T10:00Z  claude  ${CHARGE}  ticket-4417: Read the ticket`);
  });

  it("says when older sessions are left out", () => {
    expect(run("history", "--limit", "2").lines.at(-1)).toBe("(older sessions left out: --limit <n> gives more)");
    expect(run("history", "--limit", "5").lines).toHaveLength(5);
  });

  it("--since takes a date and an age", () => {
    expect(ids("history", "--since", "2026-12-03")).toEqual([LIVE, TWIN_B]);
    const hours = Math.ceil((Date.now() - Date.parse("2026-12-03T00:00:00Z")) / 36e5);
    expect(ids("history", "--since", `${hours}h`)).toEqual([LIVE, TWIN_B]);
    expect(run("history", "--since", "2026-13-45").status).toBe(2);
  });

  it("takes a relative path, as summaries and list do", () => {
    expect(ids("history", "--path", ".")).toContain(CHARGE);
    expect(ids("history", "--path", "../site")).toEqual([OTHER]);
    expect(run("summaries", "--path", ".").stdout).toContain("alive");
    expect(run("list", "--path", ".").stdout).toContain("alive");
  });

  it("--grep finds text in any message, whatever its case, with the message to read", () => {
    expect(ids("history", "--grep", "err_gap")).toEqual([CHARGE, CODEX]);
    const [charge, rollout] = json("history", "--grep", "ERR_GAP").rows;
    expect(charge.match).toEqual({ messages: 2, index: 3, role: "assistant", types: ["text"], text: "The client sends the charge again. Err_Gap is not the cause." });
    expect(rollout.match).toMatchObject({ messages: 1, index: 1, types: ["tool_result"] });
    expect(run("history", "--grep", "ERR_GAP").lines[1]).toBe("    2 messages, [3] assistant text: The client sends the charge again. Err_Gap is not the cause.");
  });

  it("--grep finds text that JSON escapes, and does not search the records themselves", () => {
    expect(ids("history", "--grep", 'charged "twice"')).toEqual([CHARGE]);
    expect(ids("history", "--grep", "sends\nthe charge")).toEqual([CHARGE]);
    expect(run("history", "--grep", "sessionId").stdout).toBe(`(no such sessions below ${shop}; --all: each registered project)\n`);
  });

  it.each(['grep "foo bar" x', String.raw`grep \"foo bar\" x`, '"command":"grep', "x\necho done", "x echo done"])("--grep finds %j in a tool call", (typed) => {
    claude(far, QUOTED, "2026-12-01", null, [["assistant", tool('grep "foo bar" x\necho done')]]);
    expect(ids("history", "--path", far, "--grep", typed)).toEqual([QUOTED]);
  });

  it("--grep looks in each log of a session, and names an earlier one", () => {
    const [past, now] = ["2026-11-20T10-00-00", "2026-11-21T10-00-00"].map((time) =>
      join(home, ".codex", "sessions", "2026", "11", "20", `rollout-${time}-${CODEX}${time.includes("21T") ? "_seg" : ""}.jsonl`));
    writeFileSync(now!, `${JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "After the rewind" }] } })}\n`);
    utimesSync(now!, 1000, 1000);
    try {
      expect(json("history", "--grep", "row 5120").rows[0].match).toMatchObject({ index: 1, log: past });
      expect(json("history", "--grep", "after the rewind").rows[0].match).not.toHaveProperty("log");
      expect(run("history", "--grep", "row 5120").lines[1]).toContain(`[1] of ${past}`);
    } finally {
      rmSync(now!);
    }
  });

  it("--grep takes a long text outside of ASCII, and any white space", () => {
    const wide = "ffff5555-0000-4000-8000-000000000013";
    claude(far, wide, "2026-12-01", null, [["user", "把可视化界面设计写进私有仓库 然后 ПРИВЕТПРИВЕТПРИВЕТ alpha\u00a0beta\fgamma"]]);
    const find = (typed: string) => ids("history", "--path", far, "--grep", typed);
    expect(find("可视化界面设计写进私有仓库")).toEqual([wide]);
    expect(find("可视化界面设计写进私有 zzqq")).toEqual([]);
    claude(far, WORDS, "2026-12-01", null, [["user", "我们会议记录".repeat(1000)]]);
    expect(find("我们 会议 记录 zzqq")).toEqual([]);
    expect(find("приветприветпривет alpha beta gamma")).toEqual([wide]);
    expect(find("приветприветпривет zzqq")).toEqual([]);
  }, 10_000);

  it("a cut leaves no half of a character", () => {
    const words = `${"🙂".repeat(100)}错误码${"🙂".repeat(100)}`;
    claude(far, SPACED, "2026-12-01", null, [["user", text(`一${words}`)]]);
    const { match } = json("history", "--path", far, "--grep", "错误码").rows[0];
    expect(match.text).toMatch(/^…🙂+错误码🙂+…$/u);
    expect(json("messages", SPACED, "--preview=2")[0].preview).toBe("一");
  });

  it("--grep finds a match beside a log that it cannot read", () => {
    const newest = join(home, ".codex", "sessions", "2026", "11", "20", `rollout-2026-11-21T10-00-00-${CODEX}_seg.jsonl`);
    writeFileSync(newest, "{}\n");
    chmodSync(newest, 0);
    try {
      expect(json("history", "--grep", "row 5120")).toMatchObject({ returned: 1, unread: 1 });
    } finally {
      rmSync(newest);
    }
  });

  it("--grep goes on after a log that it cannot read, and says so", () => {
    const log = join(home, ".codex", "sessions", "2026", "11", "20", `rollout-2026-11-20T10-00-00-${CODEX}.jsonl`);
    chmodSync(log, 0);
    try {
      expect(json("history", "--grep", "err_gap")).toMatchObject({ returned: 1, unread: 1 });
      expect(run("history", "--grep", "err_gap").lines.at(-1)).toBe("(1 session could not be searched: its log is not readable)");
    } finally {
      chmodSync(log, 0o600);
    }
  });

  it("--grep finds text on the border of two reads, and another case outside of ASCII", () => {
    const start = JSON.stringify({ type: "user", cwd: far, sessionId: FAR, timestamp: "2026-12-01T10:00:00.000Z", message: { content: "~" } }).indexOf("~");
    const pad = "~".repeat((1 << 20) - start - 5);
    claude(far, FAR, "2026-12-01", null, [["user", `${pad} border-word MÜLLER`], ["assistant", text("Read.")]]);
    const at = readFileSync(join(home, ".claude", "projects", encodeClaudeCwd(far), `${FAR}.jsonl`)).indexOf("border-word");
    expect([at < 1 << 20, at + "border-word".length > 1 << 20]).toEqual([true, true]);
    expect(ids("history", "--path", far, "--grep", "border-word")).toEqual([FAR]);
    expect(ids("history", "--path", far, "--grep", "müller")).toEqual([FAR]);
    expect(ids("history", "--path", far, "--grep", "möller")).toEqual([]);
  });

  it("--grep stops at the limit and says so", () => {
    const found = json("history", "--grep", "err_gap", "--limit", "1");
    expect(found).toMatchObject({ returned: 1, truncated: true });
    expect(json("history", "--grep", "err_gap", "--limit", "2").truncated).toBe(false);
  });

  it("--grep leaves out the session that asks", () => {
    // The process of this test is that of the session `alive`, and an ancestor of the command.
    expect(ids("history", "--grep", "I live")).toEqual([]);
    expect(ids("history", "--grep", "First twin")).toEqual([TWIN_A]);
  });

  it("--all gives a session of a nested project to the inner one", () => {
    const row = json("history", "--all").rows.find(({ sessionId }: { sessionId: string }) => sessionId === INNER);
    expect(row.project).toBe("inner");
  });

  it("--all covers each registered project and names it", () => {
    expect(ids("history", "--all", "--grep", "err_gap")).toEqual([OTHER, CHARGE, CODEX]);
    expect(json("history", "--all", "--limit", "2").rows.map((row: { project: string }) => row.project)).toEqual(["shop", "site"]);
    expect(run("history", "--all").stdout).toContain(`${OTHER}  site  Look at the logs`);
    expect(run("history", "--all", "--path", shop).status).toBe(2);
  });

  it("is what `agent search` points at", () => {
    expect(run("search", "x").stderr).toContain("yaco agent history --grep");
  });
});

describe("a session that waits for a person", () => {
  it("list and status say why", () => {
    expect(run("list").stdout).toMatch(/^alive +blocked +shop +question: Which logo\?$/m);
    expect(run("status", "alive").stdout).toMatch(/^status: +blocked\nasks: +question: Which logo\?$/m);
  });

  it("status of a session that has ended names the command that reads it", () => {
    expect(run("status", "ticket-4417").stderr).toMatch(/no live session.*yaco agent history/);
  });
});
