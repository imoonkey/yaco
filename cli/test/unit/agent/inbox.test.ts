import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inboxArgs, openInbox } from "../../../src/lib/core/agent/inbox.ts";
import type { SessionState } from "../../../src/lib/core/agent/model.ts";
import { claudeLogLabel } from "../../../src/lib/core/agent/providers/log-label.ts";
import { isTurnRecord } from "../../../src/lib/core/agent/providers/turn-end.ts";
import { encodeClaudeCwd } from "../../../src/lib/core/project/encode.ts";
import { processStart } from "../../../src/lib/core/task/lock.ts";

const SESSION = "11111111-2222-4333-8444-555555555555";
const TEXT = '<yaco-message from="w-a">\nline one\nline two\n</yaco-message>';

let home: string;
let log: string;
let server: Server | undefined;
let received: string;
const state = { handle: "r", provider: "claude", sessionPath: "/w/p", pid: process.pid, sessionId: SESSION, status: "idle", createdAt: "t", inbox: true } as SessionState;

const record = (change: object = {}) => writeFileSync(join(home, ".claude", "sessions", `${process.pid}.json`), JSON.stringify({
  pid: process.pid, sessionId: SESSION, procStart: processStart(process.pid), messagingSocketPath: join(home, "s.sock"), ...change,
}));

const listen = (onMessage: (content: string) => void) => new Promise<void>((resolve) => {
  server = createServer((socket) => socket.on("data", (data) => {
    received += data;
    onMessage(JSON.parse(String(data)).message.content);
  })).listen(join(home, "s.sock"), resolve);
});

const enqueue = (content: string) => appendFileSync(log, `${JSON.stringify({ type: "queue-operation", operation: "enqueue", content })}\n`);

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "inbox-"));
  received = "";
  vi.stubEnv("HOME", home);
  vi.stubEnv("YACO_HOME", join(home, ".yaco"));
  const project = join(home, ".claude", "projects", encodeClaudeCwd("/w/p"));
  for (const dir of [join(home, ".claude", "sessions"), project, join(home, ".yaco")]) mkdirSync(dir, { recursive: true });
  log = join(project, `${SESSION}.jsonl`);
  record();
});

afterEach(() => {
  server?.close();
  server = undefined;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const send = async (session = state) => (await openInbox(session))?.deliver(TEXT);

describe("openInbox", () => {
  it("is sent when the log has the whole text", async () => {
    await listen(enqueue);
    expect(await send()).toBe(true);
  });

  it("the same text from before is no receipt, and neither is a part of it", async () => {
    enqueue(TEXT);
    vi.useFakeTimers({ toFake: ["Date"] });
    await listen(() => {
      enqueue(TEXT.split("\n")[0]!);
      vi.setSystemTime(Date.now() + 60_000);
    });
    expect(await send()).toBe(false);
  });

  it.each<[string, () => SessionState]>([
    ["started without it", () => ({ ...state, inbox: undefined })],
    ["switched off", () => { writeFileSync(join(home, ".yaco", "inbox-off"), ""); return state; }],
    ["in the background", () => { record({ parkedJobId: "0a1b2c3d" }); return state; }],
    ["the number is of another process", () => { record({ procStart: "1" }); return state; }],
  ])("writes nothing: %s", async (_name, prepare) => {
    await listen(enqueue);
    expect(await send(prepare())).toBeUndefined();
    expect(received).toBe("");
  });

  it("lets go of a long text that Claude does not read", async () => {
    let taken = 0;
    const closed = new Promise<void>((resolve) => {
      server = createServer({ pauseOnConnect: true }, (socket) => {
        socket.on("data", (data) => { taken += data.length; }).on("close", () => resolve());
        setTimeout(() => vi.setSystemTime(Date.now() + 60_000), 200);
        setTimeout(() => socket.resume(), 500);
      }).listen(join(home, "s.sock"));
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    const long = "x".repeat(5_000_000);
    expect(await (await openInbox(state))!.deliver(long)).toBe(false);
    await closed;
    expect(taken).toBeLessThan(long.length);
  });

  it("no listener: no inbox, so the caller can paste", async () => {
    expect(await send()).toBeUndefined();
  });
});

it("each Claude gets the setting, but not beside settings of the user, and not when it is off", () => {
  expect(inboxArgs("claude", ["--model", "opus"])).toEqual(["--settings", '{"crossSessionInbound":"accept"}']);
  expect(inboxArgs("claude", ["--settings=x"])).toBeNull();
  expect(inboxArgs("codex", [])).toBeNull();
  writeFileSync(join(home, ".yaco", "inbox-off"), "");
  expect(inboxArgs("claude", [])).toBeNull();
});

it("a message in the inbox starts a turn and gives the label, but other hidden records do not", async () => {
  const line = (origin?: object) => JSON.stringify({
    type: "user", isMeta: true, origin,
    message: { content: `Another Claude session sent a message:\n${TEXT}\n\nThis came from another Claude session — not typed by your user.` },
  });
  expect([isTurnRecord(line({ kind: "peer" })), isTurnRecord(line())]).toEqual([true, false]);
  writeFileSync(log, `${line()}\n`);
  expect(await claudeLogLabel(log)).toBeNull();
  appendFileSync(log, `${line({ kind: "peer" })}\n`);
  expect(await claudeLogLabel(log)).toContain("line one");
});
