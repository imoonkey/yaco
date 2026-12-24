/** The live text: the hook command as a shell runs it, and what a reader makes of its lines. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  dropAllLiveText, LIVE_TEXT_COMMAND, liveTextFile, openLiveText, readLiveText,
} from "../src/lib/core/agent/live-text.ts";
import type { SessionState } from "../src/lib/core/agent/model.ts";

const SID = "11111111-2222-3333-4444-555555555555";
const ORIGINAL = process.env["YACO_HOME"];
let home: string;
let file: string;

const state = (extra: Partial<SessionState> = {}): SessionState => ({
  handle: "h", provider: "claude", sessionPath: "/tmp", pid: 0, sessionId: SID, status: "processing",
  createdAt: "2026-06-01T00:00:00.000Z", ...extra,
});

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "yaco live text ")); // With a space: the command quotes it.
  process.env["YACO_HOME"] = home;
  file = liveTextFile(state())!;
});
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env["YACO_HOME"];
  else process.env["YACO_HOME"] = ORIGINAL;
  rmSync(home, { recursive: true, force: true });
});

const payload = (index: number, delta: string, extra: object = {}) => ({
  session_id: SID, prompt_id: "A", hook_event_name: "MessageDisplay", message_id: "m1", index, final: false, delta, ...extra,
});
function runHook(input: object, env: Record<string, string> = {}, shell = "/bin/sh") {
  const run = spawnSync(shell, ["-c", `umask 0; ${LIVE_TEXT_COMMAND}`], {
    input: JSON.stringify(input), encoding: "utf-8",
    env: { PATH: process.env["PATH"]!, HOME: "/nonexistent", YACO_HOME: home, CLAUDE_CODE_SESSION_ID: SID, ...env },
  });
  expect(run).toMatchObject({ status: 0, stdout: "", stderr: "" }); // Claude would show the rest.
}
const line = (input: object, at = 1_800_000_000) => appendFileSync(file, `${at}\t${JSON.stringify(input)}\n`);
const read = () => readLiveText(state(), "A");

describe("the hook command", () => {
  it("writes nothing and makes no file while nobody reads the session", () => {
    runHook(payload(0, "a"));
    mkdirSync(join(home, "live-text"));
    runHook(payload(0, "a"));
    expect(existsSync(file)).toBe(false);
  });

  it("adds a line to the file of its own session, with the text as it is", async () => {
    const text = "\u2028\u2029 50% \\n \\\\ `x` $HOME \"q\" 'q' 你好\n\ttab";
    const other = "99999999-2222-3333-4444-555555555555";
    await openLiveText(file);
    await openLiveText(liveTextFile(state({ sessionId: other }))!);
    const before = Math.floor(Date.now() / 1000) * 1000;
    runHook(payload(0, text));
    runHook(payload(0, "of the other", { session_id: other }), { CLAUDE_CODE_SESSION_ID: other });
    expect((await readLiveText(state({ sessionId: other }), "A"))!.text).toBe("of the other");
    const live = (await read())!;
    expect(live).toMatchObject({ id: "m1", text, final: false });
    expect(Date.parse(live.startedAt)).toBeGreaterThanOrEqual(before);
    expect(readFileSync(file, "utf-8").split("\n")).toHaveLength(2);
  });

  it("uses the home folder when the session has no YACO_HOME", async () => {
    await openLiveText(file);
    mkdirSync(join(home, "user", ".yaco"), { recursive: true });
    const own = join(home, "user", ".yaco", "live-text", `${SID}.jsonl`);
    mkdirSync(join(own, ".."));
    writeFileSync(own, "");
    runHook(payload(0, "a"), { YACO_HOME: "", HOME: join(home, "user") });
    expect(readFileSync(own, "utf-8")).toContain('"delta":"a"');
  });

  it("does not follow an id that is a path", () => {
    mkdirSync(join(home, "live-text"));
    writeFileSync(join(home, "other.jsonl"), "");
    runHook(payload(0, "a"), { CLAUDE_CODE_SESSION_ID: "../other" });
    expect(readFileSync(join(home, "other.jsonl"), "utf-8")).toBe("");
  });

  it("is silent and writes nothing when a program is missing, in each shell", async () => {
    await openLiveText(file);
    for (const shell of ["/bin/sh", "/bin/bash"]) runHook(payload(0, "a"), { PATH: "/nonexistent" }, shell);
    expect(readFileSync(file, "utf-8")).toBe("");
    runHook(payload(0, "a"), {}, "/bin/bash");
    expect((await read())!.text).toBe("a");
  });

  it("keeps the file private when the reader deletes it during the write", async () => {
    await openLiveText(file);
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "date"), `#!/bin/sh\nrm "${file}"\necho 1800000000\n`, { mode: 0o755 });
    runHook(payload(0, "a"), { PATH: `${bin}:${process.env["PATH"]}` });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf-8")).toMatch(/^1800000000\t.*"delta":"a"/); // The time of that `date`.
  });

  it("is silent when it cannot write", async () => {
    await openLiveText(file);
    chmodSync(file, 0o400);
    runHook(payload(0, "a"));
    expect(readFileSync(file, "utf-8")).toBe("");
  });
});

describe("the file", () => {
  it("is private, and stays as it is when it is opened again", async () => {
    await openLiveText(file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, "live-text")).mode & 0o777).toBe(0o700);
    line(payload(0, "a"));
    await openLiveText(file);
    expect((await read())!.text).toBe("a");
  });

  it("starts again above 1 MB", async () => {
    await openLiveText(file);
    writeFileSync(file, "x".repeat(1024 * 1024 + 1));
    await openLiveText(file);
    expect(statSync(file)).toMatchObject({ size: 0 });
  });

  it("is only for Claude, and never outside of its folder", () => {
    expect(liveTextFile(state({ provider: "codex" }))).toBeNull();
    expect(liveTextFile(state({ sessionId: "../../x" }))).toBeNull();
    expect(liveTextFile(state({ sessionId: "pending:awaiting-first-prompt" }))).toBeNull();
  });

  it("goes with all others at a cleanup, also when there is no folder", async () => {
    await dropAllLiveText();
    await openLiveText(file);
    await dropAllLiveText();
    expect(existsSync(file)).toBe(false);
  });
});

describe("the text", () => {
  beforeEach(() => openLiveText(file));

  it("joins the pieces of the newest message, and takes the time of its first", async () => {
    line(payload(0, "old", { message_id: "m0", final: true }), 1_700_000_000);
    line(payload(0, "# A\n"), 1_800_000_000);
    line(payload(1, "b"), 1_800_000_009);
    const live = { id: "m1", startedAt: new Date(1_800_000_000_000).toISOString(), text: "# A\nb", final: false };
    expect(await read()).toEqual(live);
    line(payload(2, "c", { final: true }));
    expect(await read()).toEqual({ ...live, text: "# A\nbc", final: true });
  });

  it("does not depend on the order of the lines", async () => {
    line(payload(1, "b", { final: true }));
    expect(await read()).toBeUndefined();
    line(payload(0, "a"));
    expect(await read()).toMatchObject({ text: "ab", final: true });
  });

  it("stops at a gap, and is not final then", async () => {
    line(payload(0, "a"));
    line(payload(2, "c", { final: true }));
    expect(await read()).toMatchObject({ text: "a", final: false });
  });

  it("has nothing of a message whose start it missed", async () => {
    line(payload(0, "before", { message_id: "m0", final: true }));
    line(payload(3, "d"));
    expect(await read()).toBeUndefined();
  });

  it("skips broken lines, other turns, other sessions and subagents", async () => {
    line(payload(0, "a"));
    line(payload(0, "x", { message_id: "m4", session_id: "other" }));
    appendFileSync(file, `99999999999999999\t${JSON.stringify(payload(0, "x", { message_id: "m5" }))}\n\t${JSON.stringify(payload(0, "x", { message_id: "m6" }))}\n`);
    appendFileSync(file, `1800000000\t{"prompt_id":"A","message_id":"m2","ind\nA\n1800000000\tnull A\n1800000000\t"A"\n`);
    line(payload(0, "x", { message_id: "m2", prompt_id: "B", note: "A" }));
    line(payload(0, "x", { message_id: "m3", agent_id: "sub" }));
    expect(await read()).toMatchObject({ id: "m1", text: "a" });
  });

  it("is that of the turn that is asked for", async () => {
    line(payload(0, "a"));
    expect(await readLiveText(state(), "B")).toBeUndefined();
    rmSync(file);
    expect(await read()).toBeUndefined();
  });
});
