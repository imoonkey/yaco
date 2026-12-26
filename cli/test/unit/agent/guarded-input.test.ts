/** No key goes to an unseen dialog. The real commands run over a fake tmux that shows a
 *  recorded screen and records each key; the state file says `processing` or `idle`
 *  the whole time, as it does after the first of two dialogs was answered. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { handleAgent } from "../../../src/commands/agent/index.ts";
import { closeMenu } from "../../../src/commands/agent/close-menu.ts";
import { interrupt } from "../../../src/commands/agent/interrupt.ts";
import { takeBack } from "../../../src/commands/agent/take-back.ts";
import { setModel } from "../../../src/commands/agent/model.ts";
import { rename } from "../../../src/commands/agent/rename.ts";
import { sendExclusive } from "../../../src/commands/agent/send.ts";
import { applyHookEvent, processHookEvent } from "../../../src/lib/core/agent/hook-event.ts";
import { sendKeysWhenInputEmpty, waitForInputEmptyThenSend } from "../../../src/lib/core/agent/guarded-input.ts";
import { readState, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";
import { sleepSync } from "../../../src/lib/core/sleep.ts";
import { acquireLock } from "../../../src/lib/core/task/lock.ts";

/** A sleep only moves the clock. */
vi.mock("../../../src/lib/core/sleep.ts", () => {
  const now = Date.now.bind(Date);
  let slept = 0;
  Date.now = () => now() + slept;
  return { sleepSync: (ms: number) => { slept += ms; } };
});

const screen = (path: string) => readFileSync(new URL(`../../fixtures/screens/${path}.ansi`, import.meta.url), "utf-8");
const PROVIDERS = [
  { provider: "claude", box: screen("box/claude-busy-wide"), dialog: screen("dialog/claude-perm-two-agents") },
  { provider: "codex", box: screen("box/codex-busy-wide"), dialog: screen("dialog/codex-perm-two-agents") },
];

let dir: string;
const at = (name: string) => join(dir, name);
/** The keys that reached the pane, and the helpers that were started. */
const recorded = (name: string) => (existsSync(at(name)) ? readFileSync(at(name), "utf-8").trim().split("\n") : []);
const show = (text: string) => writeFileSync(at("screen"), text);
/** The screen after the next `paste-buffer`, or after the n-th, or with `capture` after the
 *  next look. */
const showAfter = (event: "paste" | "enter" | "clear" | "escape" | "up" | `paste-${number}` | "capture", text: string) => writeFileSync(at(`screen-after-${event}`), text);

const STATE: SessionState = {
  handle: "worker", provider: "claude", sessionPath: "/tmp/guarded-input", pid: 0, sessionId: "s",
  status: "processing", createdAt: "2026-12-23T00:00:00.000Z",
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-guard-"));
  writeFileSync(at("tmux"), `#!/bin/sh
cd "${dir}"
look() { cat screen; next capture; }
next() { [ -e "screen-after-$1" ] && mv "screen-after-$1" screen; }
# The box with all that was pasted, as the TUI draws it.
draft() {
  [ -e before ] || cp screen before
  cat buffer >> typed
  if grep -q '❯' screen; then { echo ────; printf '❯ '; cat typed; echo; echo ────; } > drawn
  else { printf '\\033[1m›\\033[0m '; sed '2,$s/^/  /' typed; printf '\\n\\n  footer\\n'; } > drawn; fi
  [ -e no-paint ] || mv drawn screen
}
enter() { rm -f typed; [ -e keep-draft ] || [ ! -e before ] || mv before screen; }
while [ $# -gt 0 ]; do
name=$1
while [ $# -gt 0 ] && [ "$1" != ";" ]; do last=$1; shift; done
[ $# -gt 0 ] && shift
case "$name" in
  capture-pane) look ;;
  paste-buffer) cat buffer >> pasted; echo >> pasted; echo paste >> keys; draft; next paste; next "paste-$(grep -c paste keys)" ;;
  send-keys) echo "$last" | sed 's/^C-u$/C-e C-u/' >> keys; [ "$last" != Enter ] || { enter; next enter; }; [ "$last" != C-u ] || { enter; next clear; }; [ "$last" != Escape ] || { next escape; [ ! -e log-after-escape ] || cat log-after-escape >> "$(cat log-path)"; }; [ "$last" != Up ] || { next up; [ ! -e log-after-up ] || cat log-after-up >> .claude/projects/-tmp-guarded-input/s.jsonl; } ;;
  load-buffer) cat > buffer ;;
  rename-session) touch "live-$last" ;;
  has-session) [ "$last" = "=worker:" ] || { name=\${last#=}; [ -e "live-\${name%:}" ] || exit 1; } ;;
esac
done
exit 0
`);
  writeFileSync(at("yaco"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/queued.part"; mv "${dir}/queued.part" "${dir}/queued"\n`);
  for (const name of ["tmux", "yaco"]) chmodSync(at(name), 0o755);
  vi.stubEnv("PATH", `${dir}:${process.env["PATH"]}`);
  vi.stubEnv("YACO_AGENT_SESSIONS_DIR", dir);
  vi.stubEnv("YACO_HOME", dir);
  vi.stubEnv("YACO_PATH", at("yaco"));
  // The tests can run in the terminal of an agent.
  for (const key of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID"]) vi.stubEnv(key, undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs(); // A new object in `process.env` would not set the PATH that finds tmux.
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); // A queued helper can still write there.
});

/** The arguments of the detached helper. Wait for it: it writes into the test folder. */
const queued = () => vi.waitFor(() => {
  const args = recorded("queued");
  expect(args).not.toEqual([]);
  return args;
});

const CONFLICT = expect.objectContaining({ code: "CONFLICT" });

const SENT = [
  ["codex", "/fast", "idle"], ["claude", "/usage", "idle"], ["claude", "!ls", "idle"],
  ["codex", "/compact", "processing"], ["claude", "/compact", "processing"],
  ["codex", "go on", "processing"], ["claude", "go on", "processing"],
] as const;

it.each(SENT)("%s that shows no work after a send of %s is %s, before any hook", async (provider, message, status) => {
  writeState({ ...STATE, provider, status: "idle", statusEnteredAt: "2026-12-24T00:00:00.000Z" });
  show(screen(`box/${provider}-empty-${provider === "claude" ? "wide" : "narrow"}`));
  await sendExclusive("worker", message);
  expect(readState("worker")!.status).toBe(status);
});

it("one frame that looks like work, before a menu, is no work", async () => {
  writeState({ ...STATE, status: "idle" });
  show(screen("box/claude-empty-wide"));
  showAfter("enter", screen("box/claude-busy-wide"));
  writeFileSync(at("menu"), screen("dialog/claude-menu-usage"));
  writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8").replace("next enter;", "next enter; cp menu screen-after-capture;"));
  await sendExclusive("worker", "/usage");
  expect(readState("worker")!.status).toBe("idle");
});

it.each(PROVIDERS)("$provider is processing when it goes on to show the work of a command", async ({ provider, box }) => {
  writeState({ ...STATE, provider, status: "idle" });
  show(box);
  await sendExclusive("worker", "/implement it");
  expect(readState("worker")!.status).toBe("processing");
});

it("a command that Codex does not know leaves the box empty, and says so", async () => {
  writeState({ ...STATE, provider: "codex", status: "idle" });
  show(screen("box/codex-empty-narrow"));
  showAfter("enter", screen("box/codex-unknown-command"));
  showAfter("clear", screen("box/codex-empty-narrow"));
  await expect(sendExclusive("worker", "/nosuch")).rejects.toThrow("does not know the command /nosuch");
  expect(recorded("keys")).toEqual(["paste", "Enter", "C-e C-u"]);
  expect(readState("worker")!.status).toBe("idle");
});

it.each([["claude", "btw-wide"], ["claude", "btw-answer-narrow"], ["claude", "btw-answering-wide"], ["claude", "btw-answering-narrow"], ["codex", "side-wide"], ["codex", "agents-wide"], ["codex", "diff-wide"]])(
  "%s: nothing is pasted while the side panel %s has the keys", async (provider, name) => {
    writeState({ ...STATE, provider, status: "idle" });
    show(screen(`dialog/${provider}-${name}`));
    await expect(sendExclusive("worker", "say ok")).rejects.toEqual(CONFLICT);
    expect(recorded("keys")).toEqual([]);
    expect(readState("worker")!.status).toBe("idle");
  });

describe("close-menu", () => {
  beforeEach(() => writeState({ ...STATE, status: "idle" }));

  it("sends one Escape, and says if the box is back", async () => {
    show(screen("dialog/claude-menu-usage"));
    showAfter("escape", screen("box/claude-empty-wide"));
    expect(await closeMenu("worker")).toBe(true);
    expect(recorded("keys")).toEqual(["Escape"]);
    show(screen("dialog/claude-menu-usage"));
    expect(await closeMenu("worker")).toBe(false);
  });

  it("sends nothing when the box is open", async () => {
    show(screen("box/claude-empty-wide"));
    expect(await closeMenu("worker")).toBe(true);
    expect(recorded("keys")).toEqual([]);
  });

  it.each(["claude-menu-login", "claude-perm-bash", "claude-btw-wide", "claude-menu-config"])("sends nothing to %s", async (name) => {
    show(screen(`dialog/${name}`));
    await expect(closeMenu("worker")).rejects.toEqual(CONFLICT);
    expect(recorded("keys")).toEqual([]);
  });

  it("sends nothing to a session that waits for an answer", async () => {
    writeState({ ...STATE, status: "blocked", blockReason: "permission" });
    show(screen("dialog/claude-menu-usage"));
    await expect(closeMenu("worker")).rejects.toEqual(CONFLICT);
    expect(recorded("keys")).toEqual([]);
  });
});

describe("take-back", () => {
  const EMPTY = "────\n❯ \n────\n";
  const holding = (text: string) => `────\n❯ ${text}\n────\n`;
  const queue = screen("box/claude-queued-wide");
  const cleared = () => { show(holding("write a poem")); writeFileSync(at("before"), EMPTY); };
  beforeEach(() => writeState(STATE));

  it("empties the box of a prompt that a Stop gave back, and the turn is over", async () => {
    cleared();
    await takeBack("worker", "write a poem ");
    expect(recorded("keys")).toEqual(["C-e C-u"]);
    expect(readState("worker")).toMatchObject({ status: "idle", idleReason: "interrupted" });
  });

  it("empties a tall box that shows only the end of the prompt", async () => {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
    show(`─── ↑ 30 more ─\n${lines.slice(30).map((line) => `  ${line}`).join("\n")}\n────\n`);
    writeFileSync(at("before"), EMPTY);
    await takeBack("worker", lines.join("\n"));
    expect(recorded("keys")).toEqual(["C-e C-u"]);
  });

  it("is not for Codex", async () => {
    writeState({ ...STATE, provider: "codex" });
    show("\x1b[1m›\x1b[0m one\n\n  mine\n\n  footer\n");
    await expect(takeBack("worker", "one")).rejects.toEqual(CONFLICT);
    expect(recorded("keys")).toEqual([]);
  });

  it.each(["write apoem", "writea poem"])("each space counts: %j", async (text) => {
    cleared();
    await expect(takeBack("worker", text)).rejects.toEqual(CONFLICT);
    expect(recorded("keys")).toEqual([]);
  });

  it.each(["write a poem now", "a poem", "x"])("presses no key for a box that holds other text than %j", async (text) => {
    cleared();
    await expect(takeBack("worker", text)).rejects.toEqual(CONFLICT);
    expect(recorded("keys")).toEqual([]);
    expect(readState("worker")?.status).toBe("processing");
  });

  it("presses no key while a dialog is open", async () => {
    show(PROVIDERS[0]!.dialog);
    await expect(takeBack("worker", "write a poem")).rejects.toEqual(CONFLICT);
    expect(recorded("keys")).toEqual([]);
  });

  describe("--waiting", () => {
    const lines = (records: object[]) => records.map((record) => `${JSON.stringify({ type: "queue-operation", ...record })}\n`).join("");
    const log = (...records: object[]) => {
      const folder = join(dir, ".claude", "projects", "-tmp-guarded-input");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "s.jsonl"), lines(records));
    };
    const logAfterUp = (...records: object[]) => writeFileSync(at("log-after-up"), lines(records));
    const enqueue = (content: string) => ({ operation: "enqueue", content });
    const popAll = (content: string) => ({ operation: "popAll", content });
    beforeEach(() => {
      vi.stubEnv("HOME", dir);
      show(queue);
      showAfter("up", holding("one\n  two"));
      writeFileSync(at("before"), EMPTY);
    });

    it("brings all that waits into the box and empties it, and the turn goes on", async () => {
      log(enqueue("old"), { operation: "dequeue" }, enqueue("one"), enqueue("<task-notification>\n<task-id>x</task-id>\n</task-notification>"), enqueue("two"));
      logAfterUp({ operation: "dequeue" }, popAll("one"), popAll("two"));
      await takeBack("worker", "one\ntwo", { waiting: true });
      expect(recorded("keys")).toEqual(["Up", "C-e C-u"]);
      expect(readState("worker")?.status).toBe("processing");
    });

    // With nothing in the queue the key brings the newest prompt of the history.
    it.each([
      ["one", ["one"], [{ operation: "remove", content: "one" }]],
      ["one\ntwo", ["one", "two"], [{ operation: "dequeue" }, { operation: "dequeue" }]],
    ])("refuses %j when the agent took it before the key, and empties the box of its copy", async (text, queued, taken) => {
      log(...queued.map(enqueue));
      logAfterUp(...taken);
      showAfter("up", holding(queued.at(-1)!));
      await expect(takeBack("worker", text, { waiting: true })).rejects.toMatchObject({ code: "CONFLICT", message: "the agent has the message already" });
      expect(recorded("keys")).toEqual(["Up", "C-e C-u"]);
    });

    const UNKNOWN = expect.objectContaining({ code: "TIMEOUT", details: { unknown: true }, message: expect.stringContaining("input box of the terminal") });

    it.each([["a dialog", PROVIDERS[0]!.dialog], ["other text", holding("mine")]])("does not refuse when the messages left the queue and %s is on the screen", async (_name, after) => {
      log(enqueue("one"), enqueue("two"));
      logAfterUp(popAll("one"), popAll("two"));
      showAfter("up", after);
      await expect(takeBack("worker", "one\ntwo", { waiting: true })).rejects.toEqual(UNKNOWN);
      expect(recorded("keys")).toEqual(["Up"]);
    });

    const tall = Array.from({ length: 40 }, (_, i) => `line ${i}`);
    const endOfTall = `─── ↑ 30 more ─\n${tall.slice(30).map((line) => `  ${line}`).join("\n")}\n────\n`;
    it.each([
      ["a short one came back", "two", holding("two"), [popAll("two")]],
      ["a tall one came back", tall.join("\n"), endOfTall, [popAll(tall.join("\n"))]],
      ["the log does not name the other one yet", "two", holding("two"), []],
    ])("presses no more keys when the agent took one message and %s", async (_name, second, after, back) => {
      log(enqueue("one"), enqueue(second));
      logAfterUp({ operation: "dequeue" }, ...back);
      showAfter("up", after);
      await expect(takeBack("worker", `one\n${second}`, { waiting: true })).rejects.toMatchObject({ code: "TIMEOUT", details: { unknown: true } });
      expect(recorded("keys")).toEqual(["Up"]);
    });

    it("leaves the text in the box when the log does not say where it came from", async () => {
      log(enqueue("one"), enqueue("two"));
      await expect(takeBack("worker", "one\ntwo", { waiting: true })).rejects.toMatchObject({ code: "TIMEOUT", details: { unknown: true } });
      expect(recorded("keys")).toEqual(["Up"]);
    });

    it.each([
      ["another one waits too", [enqueue("one"), enqueue("two"), enqueue("three")]],
      ["one is gone", [enqueue("one"), enqueue("two"), { operation: "remove", content: "two" }]],
      ["a text with a tag waits too", [enqueue("one"), enqueue("two"), enqueue("<div>mine</div>")]],
      ["a text that only starts as one of a machine waits too", [enqueue("one"), enqueue("two"), enqueue("<task-notification>what is this?")]],
      ["one is indented", [enqueue("one"), enqueue("  two")]],
      ["the spaces are others", [enqueue("one"), enqueue("t wo")]],
      ["none waits", []],
      ["there is no log", null],
    ])("presses no key when %s", async (_name, records) => {
      if (records) log(...records);
      await expect(takeBack("worker", "one\ntwo", { waiting: true })).rejects.toEqual(CONFLICT);
      expect(recorded("keys")).toEqual([]);
    });

    it("presses no key when the box does not offer them, or holds text", async () => {
      log(enqueue("one"), enqueue("two"));
      for (const other of [EMPTY, holding("mine")]) {
        show(other);
        await expect(takeBack("worker", "one\ntwo", { waiting: true })).rejects.toEqual(CONFLICT);
      }
      expect(recorded("keys")).toEqual([]);
    });
  });
});

describe("model", () => {
  const idle = { ...STATE, status: "idle" as const, statusEnteredAt: "2026-12-24T00:00:00.000Z" };
  const box = screen("box/claude-empty-wide");
  /** The hook of a dialog comes with a key, before its first paint. */
  const blockWith = (event: string) => {
    writeState({ ...idle, status: "blocked", blockReason: "permission" });
    writeFileSync(at("blocked.json"), readFileSync(at("worker.json")));
    writeState(idle);
    writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8").replace(event, `cp blocked.json worker.json; ${event}`));
  };
  beforeEach(() => { writeState(idle); show(box); });

  it("no key follows when the session asks for a permission", async () => {
    showAfter("enter", screen("dialog/claude-model-wide"));
    blockWith("next enter;");
    await expect(setModel("worker", "Haiku 5.5", "low")).rejects.toEqual(CONFLICT);
    expect(recorded("keys")).toEqual(["paste", "Enter"]);
  });

  it.each([["one effort", 1], ["no file", null], ["two efforts", 2]])("Codex with %s: Enter on the model only when it opens a list", async (_name, efforts) => {
    writeState({ ...idle, provider: "codex" });
    const codexBox = screen("box/codex-empty-narrow");
    show(codexBox);
    showAfter("enter", screen("dialog/codex-model-wide"));
    showAfter("escape", codexBox);
    vi.stubEnv("HOME", dir);
    mkdirSync(at(".codex"));
    if (efforts) writeFileSync(at(".codex/models_cache.json"), JSON.stringify({ models: [{ display_name: "GPT-6.3-Astra", supported_reasoning_levels: Array(efforts).fill({}) }] }));
    const isList = efforts === 2;
    await expect(setModel("worker", "GPT-6.3 Astra", "high")).rejects.toThrow(isList ? /./ : "could save it for all new sessions");
    expect(recorded("keys").slice(0, 3)).toEqual(["paste", "Enter", isList ? "Enter" : "Escape"]);
  });

  it("a `/model` that the TUI does not take is named as such", async () => {
    writeFileSync(at("keep-draft"), "");
    await expect(setModel("worker", "Haiku 5.5", "low")).rejects.toThrow("did not take the Enter");
    expect(recorded("keys")).toEqual(["paste", "Enter"]);
  });

  it("a refusal before the Enter leaves nothing in the box", async () => {
    showAfter("clear", box);
    writeState({ ...idle, status: "processing" });
    writeFileSync(at("busy.json"), readFileSync(at("worker.json")));
    writeState(idle);
    writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8").replace("echo paste >> keys;", "echo paste >> keys; cp busy.json worker.json;"));
    await expect(setModel("worker", "Haiku 5.5", "low")).rejects.toThrow("Not sent");
    expect(recorded("keys")).toEqual(["paste", "C-e C-u"]);
  });
});

describe.each(PROVIDERS)("$provider", ({ provider, box, dialog }) => {
  const state = { ...STATE, provider };
  beforeEach(() => writeState(state));

  describe("with a dialog on the screen", () => {
    beforeEach(() => show(dialog));

    it.each(["idle", "processing"] as const)("send refuses while %s, and keeps the status", async (status) => {
      writeState({ ...state, status });
      await expect(sendExclusive("worker", "hi")).rejects.toEqual(CONFLICT);
      expect(recorded("keys")).toEqual([]);
      expect(readState("worker")?.status).toBe(status);
    });

    it("a Stop refuses", async () => {
      await expect(interrupt("worker")).rejects.toEqual(CONFLICT);
      expect(recorded("keys")).toEqual([]);
    });

    it("the command after start or rename waits in the helper", async () => {
      expect(sendKeysWhenInputEmpty(state, "/rename worker")).toBe("queued");
      expect(await queued()).toEqual(
        ["agent", "_send-when-input-empty", "worker", provider, state.createdAt, "/rename worker"]);
      expect(waitForInputEmptyThenSend(state, "/rename worker", 2000)).toBe("timeout");
      expect(recorded("keys")).toEqual([]);
    });

    it("rename renames, and presses nothing", async () => {
      await rename("worker", "other");
      expect(readState("other")?.status).toBe("processing");
      expect(await queued()).toContain("/rename other");
      expect(recorded("keys")).toEqual([]);
    });
  });

  it("a sent `/compact` keeps the idle that it ends in", async () => {
    show(box);
    const idle = { ...state, status: "idle" as const, statusEnteredAt: "2026-12-24T00:00:00.000Z", notice: "Done." };
    writeState(idle);
    await sendExclusive("worker", "/compact");
    const working = readState("worker")!;
    expect(working.status).toBe("processing");
    const compact = (from: SessionState, event: "PreCompact" | "PostCompact") =>
      applyHookEvent(from, event, "s", true, undefined, undefined, undefined, undefined, "manual")!;
    expect(compact(compact(working, "PreCompact"), "PostCompact")).toEqual(idle);
  });

  describe("the helper", () => {
    beforeEach(() => show(box));
    const helper = (text: string) =>
      handleAgent(["_send-when-input-empty", "worker", provider, state.createdAt, text, "--timeout-ms", "1000"], { json: true });

    it("sends a slash command", async () => {
      await helper("/rename worker");
      expect(recorded("pasted")).toEqual(["/rename worker"]);
    });

    it.each(["hello", '<yaco-message from="yaco-app">\nhello\n</yaco-message>', '/x <yaco-message from="yaco-app">'])("refuses any other text: %s", async (text) => {
      await expect(helper(text)).rejects.toThrow("only a slash command");
      expect(recorded("keys")).toEqual([]);
    });
  });

  describe("with a dialog that opens on the way", () => {
    beforeEach(() => show(box));

    it("send pastes no second part and presses no Enter", async () => {
      showAfter("paste", dialog);
      await expect(sendExclusive("worker", "one\ntwo\nthree")).rejects.toEqual(CONFLICT);
      expect(recorded("keys")).toEqual(["paste"]);
    });

    it("send presses no Enter after the last line", async () => {
      showAfter("paste", dialog);
      await expect(sendExclusive("worker", "one")).rejects.toThrow("the text can be in the terminal");
      expect(recorded("keys")).toEqual(["paste"]);
    });

    it("send presses no Enter when the dialog holds the same words", async () => {
      showAfter("paste", dialog);
      const words = dialog.replace(/\x1b\[[\d;]*m/g, "").split("\n").map((line) => line.trim()).filter((line) => /\w{3}/.test(line));
      await expect(sendExclusive("worker", words.at(-1)!)).rejects.toThrow("a dialog can be open there");
      expect(recorded("keys")).toEqual(["paste"]);
    });

    it("send pastes nothing when it opens after the first look", async () => {
      showAfter("capture", dialog);
      await expect(sendExclusive("worker", "one")).rejects.toEqual(CONFLICT);
      expect(recorded("keys")).toEqual([]);
    });

    it("send keeps the status of a hook that comes after the first look", async () => {
      writeState({ ...state, status: "idle" });
      const blocked = JSON.stringify({ ...state, status: "blocked", blockReason: "question" });
      writeFileSync(at("blocked.json"), blocked);
      // The hook runs during the look; its dialog is not painted yet.
      writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8").replace("cat screen;", "cat screen; cp blocked.json worker.json;"));
      await expect(sendExclusive("worker", "one")).rejects.toEqual(CONFLICT);
      expect(recorded("keys")).toEqual([]);
      expect(readState("worker")).toEqual(JSON.parse(blocked));
    });

    it("a slash command gets no Enter", () => {
      showAfter("paste", dialog);
      expect(waitForInputEmptyThenSend(state, "/rename worker", 2000)).toBe("timeout");
      expect(recorded("keys")).toEqual(["paste"]);
    });
  });

  describe("with images", () => {
    const images = ["/u/a.png", "/u/b.png"];
    const rule = "─".repeat(40);
    const holding = (text: string) => (provider === "claude"
      ? `${rule}\n❯\u00a0${text}\n${rule}\n  status`
      : `\x1b[1m›\x1b[0m ${text}\n\n  probe · main`);
    const keys = (pastes: number) => Array(pastes).fill("paste");
    beforeEach(() => show(box));

    it("waits for the mark of each path before the next key", async () => {
      // The text has a mark of its own, which is no image.
      showAfter("paste-1", holding("explain [Image #1] please"));
      showAfter("paste-2", holding("explain [Image #1] please [Image #4]"));
      showAfter("paste-3", holding("explain [Image #1] please [Image #4] [Image #5]"));
      await sendExclusive("worker", "explain [Image #1] please", { images });
      expect(recorded("pasted")).toEqual(["explain [Image #1] please ", ...images]);
      expect(recorded("keys")).toEqual([...keys(3), "Enter"]);
    });

    it("sends an image without a text", async () => {
      showAfter("paste-2", holding("[Image #1]"));
      await sendExclusive("worker", "", { images: ["/u/a.png"] });
      expect(recorded("keys")).toEqual([...keys(2), "Enter"]);
    });

    it("pastes no image when a dialog opens after the space of an empty text", async () => {
      showAfter("paste-1", dialog);
      await expect(sendExclusive("worker", "", { images: ["/u/a.png"] })).rejects.toThrow("a dialog can be open there");
      expect(recorded("keys")).toEqual(keys(1));
    });

    it("presses no more key when the agent does not take the first or the last one", async () => {
      showAfter("paste-1", holding("explain [Image #1] please"));
      await expect(sendExclusive("worker", "explain [Image #1] please", { images })).rejects.toThrow("did not take an image");
      expect(recorded("keys")).toEqual(keys(2));

      rmSync(at("keys"));
      show(box);
      showAfter("paste-1", holding("look"));
      showAfter("paste-2", holding("look [Image #1]"));
      await expect(sendExclusive("worker", "look", { images })).rejects.toThrow("the text can be in the terminal");
      expect(recorded("keys")).toEqual(keys(3));
    });

    it.each([
      ["the text", 1],
      ["the first image", 2],
      ["the last image", 3],
    ])("presses no more key when a dialog opens after %s", async (_what, pastes) => {
      const texts = ["look", "look [Image #1]", "look [Image #1] [Image #2]"];
      texts.forEach((text, i) => showAfter(`paste-${i + 1}`, i + 1 < pastes ? holding(text) : dialog));
      await expect(sendExclusive("worker", "look", { images })).rejects.toEqual(CONFLICT);
      expect(recorded("keys")).toEqual(keys(pastes));
    });

    it("presses no more key when a dialog opens during the wait for a mark, also when it closes again", async () => {
      const marked = holding("look [Image #1]");
      // After the paste of the image: a look at the box, one at the dialog, then the mark.
      ["box", "dialog", "marked"].forEach((name, i) => writeFileSync(at(name), [holding("look"), dialog, marked][i]!));
      showAfter("paste-1", holding("look"));
      writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8").replace("cat screen;", `if [ "$(grep -c paste keys)" = 2 ]; then
    echo look >> looks
    case $(grep -c look looks) in 1) cp box screen ;; 2) cp dialog screen ;; *) cp marked screen ;; esac
  fi
  cat screen;`));
      await expect(sendExclusive("worker", "look", { images: ["/u/a.png"] })).rejects.toThrow("a dialog can be open there");
      expect(recorded("looks")).toHaveLength(2);
      expect(recorded("keys")).toEqual(keys(2));
    });

    it("presses no more key when the hook of a dialog comes with the mark", async () => {
      writeFileSync(at("blocked.json"), JSON.stringify({ ...state, status: "blocked", blockReason: "permission" }));
      showAfter("paste-1", holding("look"));
      showAfter("paste-2", holding("look [Image #1]"));
      writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8")
        .replace("cat screen;", 'cat screen; [ "$(grep -c paste keys)" = 2 ] && cp blocked.json worker.json;'));
      await expect(sendExclusive("worker", "look", { images: ["/u/a.png"] })).rejects.toEqual(CONFLICT);
      expect(recorded("keys")).toEqual(keys(2));
      expect(readState("worker")?.status).toBe("blocked");
    });

    it("never answers a question, also when the caller does not ask for a ready session", async () => {
      writeState({ ...state, status: "blocked", blockReason: "question" });
      await expect(sendExclusive("worker", "look", { images, ifReady: false })).rejects.toEqual(CONFLICT);
      expect(recorded("keys")).toEqual([]);
    });

    it("does not join a draft that has an image", async () => {
      show(provider === "claude" ? holding("[Image #1]") : holding("\n\n  old [Image #1]"));
      await expect(sendExclusive("worker", "look", { images })).rejects.toThrow("holds unsent text");
      expect(recorded("keys")).toEqual([]);
    });
  });

  it.each(["idle", "processing", "starting"] as const)("a plain send while %s does not reach a dialog either", async (status) => {
    show(dialog);
    writeState({ ...state, status });
    await expect(sendExclusive("worker", "one")).rejects.toEqual(CONFLICT);
    expect(recorded("keys")).toEqual([]);
  });

  it("does not join a draft that appears after the first look", async () => {
    const draft = screen(provider === "claude" ? "box/claude-pasted-text" : "box/codex-numbered-draft");
    show(box);
    showAfter("capture", draft);
    await expect(sendExclusive("worker", "one")).rejects.toThrow("holds unsent text");
    show(box);
    showAfter("capture", draft);
    expect(waitForInputEmptyThenSend(state, "/rename worker", 2000)).toBe("timeout");
    expect(recorded("keys")).toEqual([]);
  });

  it("a send, a Stop and a rename do not reach a session that took the name while they waited", async () => {
    show(box);
    const other = await acquireLock(at(".send-worker"));
    const waiting = [sendExclusive("worker", "one"), interrupt("worker"), rename("worker", "other")];
    writeState({ ...state, createdAt: "2026-12-24T00:00:00.000Z" });
    other.release();
    for (const result of await Promise.allSettled(waiting)) {
      expect(result).toMatchObject({ status: "rejected", reason: { code: "CONFLICT" } });
    }
    expect(readState("worker")?.createdAt).toBe("2026-12-24T00:00:00.000Z");
    expect(recorded("keys")).toEqual([]);
  });

  describe("from another agent", () => {
    const PARENT_CREATED = "2026-12-22T00:00:00.000Z";
    const from = (name: string, createdAt = PARENT_CREATED) =>
      writeState({ ...STATE, handle: name, pid: process.pid, sessionId: name, createdAt });
    const blockedChildOf = (parentSession?: string) => {
      show(dialog);
      writeState({ ...state, status: "blocked", blockReason: "question", ...(parentSession && { parentSession, parentCreatedAt: PARENT_CREATED }) });
    };
    beforeEach(() => { show(box); from("w-1"); });

    it("names the sender", async () => {
      await sendExclusive("worker", "Done.\nSee /r/report.md");
      expect(recorded("pasted").join("\n").replace(/\n+/g, "\n")).toBe('<yaco-message from="w-1">\nDone.\nSee /r/report.md\n</yaco-message>');
      expect(recorded("keys").at(-1)).toBe("Enter");
    });

    it.each(["/compact keep the plan", "/clear"])("leaves the command %s as it is", async (command) => {
      await sendExclusive("worker", command);
      expect(recorded("pasted")).toEqual([command]);
    });

    it("marks a text that starts with a path", async () => {
      await sendExclusive("worker", "/r/report.md is ready");
      expect(recorded("pasted")[0]).toBe('<yaco-message from="w-1">');
    });

    it("does not mark what the app sends", async () => {
      vi.stubEnv("YACO_AGENT_SPAWNED_BY", "user:web");
      await sendExclusive("worker", "one");
      expect(recorded("pasted")).toEqual(["one"]);
    });

    it("answers the dialog of its own child, without a mark", async () => {
      blockedChildOf("w-1");
      await sendExclusive("worker", "2");
      expect(recorded("pasted")).toEqual(["2"]);
    });

    it.each([undefined, "w-2"])("does not reach the dialog of a session whose parent is %s", async (parentSession) => {
      blockedChildOf(parentSession);
      await expect(sendExclusive("worker", "Done.")).rejects.toEqual(CONFLICT);
      expect(recorded("keys")).toEqual([]);
      expect(readState("worker")?.status).toBe("blocked");
    });

    it.each(["2026-12-24T00:00:00.000Z", "2026-12-21T00:00:00.000Z"])("does not reach the dialog of a child whose parent had the same name before (%s)", async (createdAt) => {
      from("w-1", createdAt);
      blockedChildOf("w-1");
      await expect(sendExclusive("worker", "Done.")).rejects.toEqual(CONFLICT);
      expect(recorded("keys")).toEqual([]);
    });

    it("does not reach the dialog when another session gets the handle of the sender in the wait for the lock", async () => {
      from("w-1", "2026-12-21T00:00:00.000Z");
      blockedChildOf("w-1");
      const other = await acquireLock(at(".send-worker"));
      const waiting = sendExclusive("worker", "Done.");
      from("w-1");
      other.release();
      await expect(waiting).rejects.toEqual(CONFLICT);
      expect(recorded("keys")).toEqual([]);
    });

    it.each([["no list", "exit 1"], ["a missing ancestor", `echo "${process.pid} 999999999 node"`]])("reaches no dialog when the processes cannot be read (%s), also with the id of the parent", async (_what, ps) => {
      vi.stubEnv("CLAUDE_CODE_SESSION_ID", "w-1");
      vi.spyOn(process, "platform", "get").mockReturnValue("darwin"); // There `ps` reads them.
      writeFileSync(at("ps"), `#!/bin/sh\n${ps}\n`);
      chmodSync(at("ps"), 0o755);
      blockedChildOf("w-1");
      await expect(sendExclusive("worker", "Done.")).rejects.toEqual(CONFLICT);
      expect(recorded("keys")).toEqual([]);
    });

    it("says so when no session holds the agent, and reaches no dialog", async () => {
      rmSync(at("w-1.json"));
      vi.stubEnv("CODEX_THREAD_ID", "not-a-session");
      await sendExclusive("worker", "Done.");
      expect(recorded("pasted")[0]).toBe('<yaco-message from="unknown-agent">');
      rmSync(at("keys"));
      from("unknown-agent");
      writeState({ ...readState("unknown-agent")!, pid: 0 });
      blockedChildOf("unknown-agent");
      await expect(sendExclusive("worker", "Done.")).rejects.toEqual(CONFLICT);
      expect(recorded("keys")).toEqual([]);
    });
  });

  it("types when the box is open", async () => {
    show(box);
    await sendExclusive("worker", "one\ntwo\nthree");
    expect(await interrupt("worker")).toEqual({ interrupted: true, ended: false });
    expect(sendKeysWhenInputEmpty(state, "/rename worker")).toBe("sent");
    expect(recorded("keys")).toEqual(["paste", "paste", "Enter", "Escape", "paste", "Enter"]);
  });

  it("sends a text that starts with a blank line", async () => {
    show(box);
    await sendExclusive("worker", "\nPlease check\nthe report");
    expect(recorded("keys")).toEqual(["paste", "paste", "Enter"]);
  });

  it("presses no Enter while the box does not show the whole text", async () => {
    show(box);
    writeFileSync(at("no-paint"), "");
    await expect(sendExclusive("worker", "one\ntwo\nthree")).rejects.toThrow("does not show the whole text. Not sent");
    expect(recorded("keys")).toEqual(["paste"]);
  });

  it("does not say sent while the text stays in the box after the Enter", async () => {
    show(box);
    writeFileSync(at("keep-draft"), "");
    await expect(sendExclusive("worker", "one")).rejects.toThrow("did not take the Enter");
    expect(recorded("keys")).toEqual(["paste", "Enter"]);
  });

  it("takes back what it pasted when it cannot send the rest", async () => {
    show(box);
    const shown = "one\n  tw";
    showAfter("paste-1", provider === "claude" ? `────\n❯ ${shown}\n────\n` : `\x1b[1m›\x1b[0m ${shown}\n\n  footer\n`);
    await expect(sendExclusive("worker", "one\ntwo\nthree")).rejects.toThrow(/whole text\. Not sent$/);
    expect(recorded("keys")).toEqual(["paste", "C-e C-u"]);
  });

  it("presses no key when the hook of a dialog comes with the text", async () => {
    show(box);
    writeFileSync(at("blocked.json"), JSON.stringify({ ...state, status: "blocked", blockReason: "permission" }));
    writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8").replace("draft; next paste;", "draft; next paste; cp blocked.json worker.json;"));
    await expect(sendExclusive("worker", "go on")).rejects.toThrow("the text can be in the terminal");
    expect(recorded("keys")).toEqual(["paste"]);
  });

  it("deletes nothing when another text is in the box", async () => {
    show(box);
    showAfter("paste-1", provider === "claude" ? "────\n❯ mine\n────\n" : "\x1b[1m›\x1b[0m mine\n\n  footer\n");
    await expect(sendExclusive("worker", "one")).rejects.toThrow("the text can be in the terminal");
    expect(recorded("keys")).toEqual(["paste"]);
  });

  it("waits for a box that a repaint hides", async () => {
    show("");
    showAfter("capture", box);
    await sendExclusive("worker", "one");
    expect(recorded("keys")).toEqual(["paste", "Enter"]);
  });
});

it("a failed send restores the status as it was, but not over a newer one", async () => {
  const idle: SessionState = {
    ...STATE, status: "idle", statusEnteredAt: "2026-12-23T00:00:01.000Z", idleReason: "interrupted", notice: "Done.",
  };
  const { box, dialog } = PROVIDERS[0]!;
  writeState(idle);
  show(box);
  showAfter("paste", dialog);
  await expect(sendExclusive("worker", "one")).rejects.toEqual(CONFLICT);
  expect(readState("worker")).toEqual(idle);

  const newer: SessionState = { ...STATE, status: "processing", statusEnteredAt: "2026-12-23T00:00:02.000Z" };
  writeFileSync(at("newer.json"), JSON.stringify(newer));
  writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8").replace("echo paste >> keys;", "echo paste >> keys; cp newer.json worker.json;"));
  show(box);
  showAfter("paste", dialog);
  await expect(sendExclusive("worker", "one")).rejects.toEqual(CONFLICT);
  expect(readState("worker")).toEqual(newer);
});

it("a rename waits for a send, so that its hint does not move to the new name", async () => {
  const { box, dialog } = PROVIDERS[0]!;
  writeState({ ...STATE, status: "idle" });
  show(box);
  showAfter("paste", dialog);
  const other = await acquireLock(at(".send-worker"));
  const renamed = rename("worker", "other");
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(readState("worker")).not.toBeNull(); // Still the old name.
  other.release();
  await renamed;
  expect(readState("worker")).toBeNull();
  expect(readState("other")?.status).toBe("idle");
});

it("a failed send takes nothing back when a hook writes while tmux answers", async () => {
  const { box, dialog } = PROVIDERS[0]!;
  const newer: SessionState = { ...STATE, status: "processing", statusEnteredAt: "2026-12-23T00:00:02.000Z" };
  writeState({ ...STATE, status: "idle" });
  writeFileSync(at("newer.json"), JSON.stringify(newer));
  // Only the rollback asks for the session.
  writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8")
    .replace('case "$name" in', 'case "$name" in\n  has-session) cp newer.json worker.json ;;'));
  show(box);
  showAfter("paste", dialog);
  await expect(sendExclusive("worker", "one")).rejects.toEqual(CONFLICT);
  expect(readState("worker")).toEqual(newer);
});

describe("a Stop", () => {
  beforeEach(() => show(PROVIDERS[0]!.box));

  it.each(["idle", "blocked", "starting", "crashed"] as const)("does nothing while %s", async (status) => {
    writeState({ ...STATE, status });
    expect((await interrupt("worker")).interrupted).toBe(false);
    expect(recorded("keys")).toEqual([]);
  });

  it("reads the status again after a send that held the lock", async () => {
    writeState(STATE);
    const other = await acquireLock(at(".send-worker"));
    const stopped = interrupt("worker");
    writeState({ ...STATE, status: "blocked", blockReason: "question" });
    other.release();
    expect((await stopped).interrupted).toBe(false);
    expect(recorded("keys")).toEqual([]);
  });

  it("does nothing when the turn ends during the look", async () => {
    writeState(STATE);
    show("");
    // The hook of the end of the turn runs between the first look and the second.
    writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8").replace("cat screen;", `sed -i.old s/processing/idle/ worker.json;`));
    expect((await interrupt("worker")).interrupted).toBe(false);
    expect(recorded("keys")).toEqual([]);
  });

  describe("whose end the log tells", () => {
    const claude = (text: string) => ({ type: "user", message: { role: "user", content: [{ type: "text", text }] } });
    const event = (type: string, extra = {}) => ({ type: "event_msg", payload: { type, ...extra } });
    const CASES: { provider: string; log: string; before: object; end: object; next: object }[] = [
      { provider: "claude", log: ".claude/projects/-tmp-guarded-input/s.jsonl", before: claude("Go"), end: claude("[Request interrupted by user]"), next: claude("And then this") },
      { provider: "codex", log: ".codex/sessions/2026/12/25/rollout-2026-12-25T00-00-00-s.jsonl", before: event("task_started"), end: event("turn_aborted", { reason: "interrupted" }), next: event("task_started") },
    ];
    const lines = (...records: object[]) => records.map((record) => `${JSON.stringify(record)}\n`).join("");
    const RUNS: SessionState = { ...STATE, statusEnteredAt: "2026-12-23T00:00:01.000Z", turn: { id: "A", startedAt: "2026-12-23T00:00:01.000Z" } };

    function run({ provider, log, before }: (typeof CASES)[number], ...after: object[]): void {
      vi.stubEnv("HOME", dir);
      mkdirSync(dirname(at(log)), { recursive: true });
      writeFileSync(at(log), lines(before));
      writeFileSync(at("log-path"), at(log));
      writeFileSync(at("log-after-escape"), lines(...after));
      writeState({ ...RUNS, provider });
      show(screen(`box/${provider}-empty-${provider === "claude" ? "wide" : "narrow"}`));
    }

    it.each(CASES)("is idle at once in $provider, and a late tool does not start it again", async (c) => {
      run(c, c.end);
      expect(await interrupt("worker")).toEqual({ interrupted: true, ended: true });
      const stopped = readState("worker")!;
      expect(stopped).toMatchObject({ status: "idle", idleReason: "interrupted", pastTurns: ["A"] });
      for (const late of ["PreToolUse", "PostToolUse", "PostToolUseFailure"]) {
        expect(processHookEvent(stopped, late, { prompt_id: "A", tool_name: "Bash" })).toBeNull();
      }
      expect(processHookEvent(stopped, "PreToolUse", { prompt_id: "B", tool_name: "Bash" })).toMatchObject({ status: "processing", turn: { id: "B" } });
    });

    it.each(CASES)("works on in $provider when a message that waited begins", async (c) => {
      run(c, c.end, c.next);
      expect(await interrupt("worker")).toEqual({ interrupted: true, ended: false });
      expect(readState("worker")!.status).toBe("processing");
    });

    it("does not take the end of an older turn for its own", async () => {
      run({ ...CASES[0]!, before: CASES[0]!.end });
      expect(await interrupt("worker")).toEqual({ interrupted: true, ended: false });
      expect(readState("worker")!.status).toBe("processing");
    });

    it("works on when the screen shows work", async () => {
      run(CASES[0]!, CASES[0]!.end);
      show(PROVIDERS[0]!.box);
      expect((await interrupt("worker")).ended).toBe(false);
      expect(readState("worker")!.status).toBe("processing");
    });

    it("leaves a turn that a hook opened meanwhile", async () => {
      run(CASES[0]!, CASES[0]!.end);
      writeFileSync(at("newer.json"), JSON.stringify({ ...RUNS, turn: { ...RUNS.turn!, id: "B" } }));
      writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8").replace("next escape;", "next escape; touch stopped;")
        .replace("cat screen;", "[ ! -e stopped ] || cp newer.json worker.json; cat screen;"));
      expect((await interrupt("worker")).ended).toBe(false);
      expect(readState("worker")).toMatchObject({ status: "processing", turn: { id: "B" } });
    });

    it("a send after it works at once", async () => {
      run(CASES[0]!, CASES[0]!.end);
      await Promise.all([interrupt("worker"), sendExclusive("worker", "go on")]);
      expect(recorded("keys")).toEqual(["Escape", "paste", "Enter"]);
      expect(readState("worker")!.status).toBe("processing");
    });

    it.each([
      ["the terminal cannot be read", 'cat screen;', "[ ! -e stopped ] || exit 1; cat screen;"],
      ["the log is gone", 'cat screen;', '[ ! -e stopped ] || rm -f "$(cat log-path)"; cat screen;'],
    ])("is a good Stop also when %s after the key", async (_, from, to) => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      run(CASES[0]!, CASES[0]!.end);
      writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8").replace("next escape;", "next escape; touch stopped;").replace(from, to));
      expect(await interrupt("worker")).toEqual({ interrupted: true, ended: false });
      expect(recorded("keys")).toEqual(["Escape"]);
      expect(errors).toHaveBeenCalledTimes(1);
    });

    it("follows the log also when a draft was in the box before the Stop", async () => {
      run(CASES[0]!);
      show("────\n❯ my draft\n────\n");
      writeFileSync(at("late"), lines(CASES[0]!.end));
      writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8").replace("next escape;", "next escape; touch stopped;")
        .replace("cat screen;", '[ ! -e stopped ] || [ ! -e late ] || { cat late >> "$(cat log-path)"; rm late; }; cat screen;'));
      expect((await interrupt("worker")).ended).toBe(true);
    });

    describe("while only a subagent works in the background", () => {
      const answer = { type: "assistant", message: { stop_reason: "end_turn", content: [{ type: "text", text: "started" }] } };
      const runAlone = (tasks: object[], record: object = {}) => {
        run(CASES[0]!);
        writeFileSync(at(CASES[0]!.log), lines(answer, record));
        writeState({ ...RUNS, turn: undefined });
        mkdirSync(at("running/worker"), { recursive: true });
        writeFileSync(at("running/worker/background.json"), JSON.stringify({ createdAt: RUNS.createdAt, logId: "s", isComplete: true, tasks }));
      };
      const agent = { id: "a", kind: "agent", since: { size: 0, time: 0 } };

      it.each([["its turn ended", {}], ["a Stop ended its turn", CASES[0]!.end]])("says so when %s, and presses no key: a second Escape opens the rewind dialog", async (_, record) => {
        runAlone([agent], record);
        await expect(interrupt("worker")).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("only a subagent works") });
        expect(recorded("keys")).toEqual([]);
      });

      it("stops a `/compact`, and a turn whose first paint comes after the first look", async () => {
        runAlone([agent]);
        writeState({ ...RUNS, turn: undefined, compacting: true });
        expect((await interrupt("worker")).interrupted).toBe(true);
        runAlone([agent]);
        showAfter("capture", screen("box/claude-busy-wide"));
        expect((await interrupt("worker")).interrupted).toBe(true);
      });

      it.each([
        ["no subagent runs", [{ ...agent, since: null }, { ...agent, kind: "shell" }], {}, "box/claude-empty-wide"],
        ["the subagent was stopped", [agent], { type: "queue-operation", operation: "enqueue", timestamp: "2026-12-23T00:00:09.000Z", content: "<task-notification>\n<task-id>a</task-id>\n<status>killed</status>\n</task-notification>" }, "box/claude-empty-wide"],
        ["the log shows a new prompt", [agent], CASES[0]!.before, "box/claude-empty-wide"],
        ["the screen shows work", [agent], {}, "box/claude-busy-wide"],
      ])("stops as always when %s", async (_, tasks, record, name) => {
        runAlone(tasks, record);
        show(screen(name));
        expect((await interrupt("worker")).interrupted).toBe(true);
        expect(recorded("keys")).toEqual(["Escape"]);
      });
    });

    it("does not wait for the log when the prompt is back in the box", async () => {
      run(CASES[0]!);
      showAfter("escape", "────\n❯ Go\n────\n");
      const start = Date.now();
      expect((await interrupt("worker")).ended).toBe(false);
      expect(Date.now() - start).toBeLessThan(1000);
    });
  });

  it("is NOT_FOUND without a session", async () => {
    await expect(interrupt("ghost")).rejects.toEqual(expect.objectContaining({ code: "NOT_FOUND" }));
  });
});

describe("a slash command", () => {
  beforeEach(() => {
    show(PROVIDERS[0]!.box);
    writeState(STATE);
  });

  it("does not reach a later session of the same name", async () => {
    writeState({ ...STATE, createdAt: "2026-12-24T00:00:00.000Z" });
    expect(waitForInputEmptyThenSend(STATE, "/rename worker", 2000)).toBe("missing");
    expect(sendKeysWhenInputEmpty(STATE, "/rename worker")).toBe("queued");
    await queued();
    expect(recorded("keys")).toEqual([]);
  });

  it("waits while the state is blocked: the dialog comes after its hook", () => {
    writeState({ ...STATE, status: "blocked", blockReason: "permission" });
    expect(waitForInputEmptyThenSend(STATE, "/rename worker", 2000)).toBe("timeout");
    expect(recorded("keys")).toEqual([]);
  });

  it("waits while another sender has the lock", async () => {
    const other = await acquireLock(at(".send-worker"));
    expect(waitForInputEmptyThenSend(STATE, "/rename worker", 2000)).toBe("timeout");
    other.release();
    expect(waitForInputEmptyThenSend(STATE, "/rename worker", 2000)).toBe("sent");
    expect(recorded("keys")).toEqual(["paste", "Enter"]);
  });
});

it("a send waits longer than one paste and one Enter of another send can take", async () => {
  writeState(STATE);
  show(PROVIDERS[0]!.box);
  const other = await acquireLock(at(".send-worker"));
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  try {
    const sent = sendExclusive("worker", "hello");
    sleepSync(16_000);
    await vi.advanceTimersByTimeAsync(100);
    other.release();
    await vi.advanceTimersByTimeAsync(100);
    await sent;
  } finally {
    vi.useRealTimers();
  }
  expect(recorded("keys")).toEqual(["paste", "Enter"]);
});

it("starts tmux only for a look or a key", async () => {
  writeState(STATE);
  show(PROVIDERS[0]!.box);
  writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8").replace('while [ $# -gt 0 ]; do\nname', 'echo "$1" >> starts\nwhile [ $# -gt 0 ]; do\nname'));
  await sendExclusive("worker", "one\ntwo\nthree");
  expect(recorded("starts")).toEqual([
    "capture-pane", "load-buffer", "paste-buffer", "paste-buffer", "capture-pane", "send-keys", "has-session", "capture-pane",
  ]);
});

it.each(["processing", "blocked"] as const)("a session that is gone while its state says %s is not found", async (status) => {
  writeState({ ...STATE, status, ...(status === "blocked" && { blockReason: "question" }) });
  writeFileSync(at("tmux"), "#!/bin/sh\nexit 1\n");
  await expect(sendExclusive("worker", "one")).rejects.toMatchObject({ code: "NOT_FOUND", message: 'Session "worker" not found' });
  expect(readState("worker")?.status).toBe(status);
});

describe("a dialog that Claude hides", () => {
  const HIDDEN = [["scrolled up", screen("dialog/claude-scrolled-up-narrow")], ["behind the transcript", screen("dialog/claude-transcript-view-narrow")]] as const;
  const block = (provider: string, blockReason: "question" | "permission") => writeState({ ...STATE, provider, status: "blocked", blockReason });

  it.each(HIDDEN)("%s takes no text, and no send is reported", async (_, hidden) => {
    for (const reason of ["question", "permission"] as const) {
      block("claude", reason);
      show(hidden);
      await expect(sendExclusive("worker", "hi")).rejects.toThrow("Nothing was sent");
      expect(recorded("keys")).toEqual([]);
      expect(readState("worker")).toMatchObject({ status: "blocked", blockReason: reason });
    }
  });

  it("gets no Enter when it hides after the text", async () => {
    block("claude", "question");
    show(screen("dialog/claude-single-open"));
    showAfter("paste", HIDDEN[0][1]);
    await expect(sendExclusive("worker", "hi")).rejects.toThrow("can be in the terminal");
    expect(recorded("keys")).toEqual(["paste"]);
  });

  it("is not an answer with the same words, above the help of its question", async () => {
    const question = screen("dialog/claude-three-1-text-wide");
    expect(question).toContain("second line");
    block("claude", "question");
    show(question);
    showAfter("paste", question.replace("second line", "Waiting for your answer ↓"));
    await sendExclusive("worker", "Waiting for your answer ↓");
    expect(recorded("keys")).toEqual(["paste", "Enter"]);
  });

  it("is one of Claude only", async () => {
    block("codex", "question");
    show(HIDDEN[0][1]);
    await sendExclusive("worker", "hi");
    expect(recorded("keys")).toEqual(["paste", "Enter"]);
  });
});

describe.each(PROVIDERS)("a draft for the user in $provider", ({ provider, box, dialog }) => {
  const START = "> 合并 PR 12 \"now\"? It goes to all customers at once.\nMy answer: ";
  const draft = (text = START) => sendExclusive("worker", text, { draft: true });
  beforeEach(() => { writeState({ ...STATE, provider }); show(box); });

  it("is pasted without an Enter, and the status stays", async () => {
    await draft();
    expect(recorded("keys")).toEqual(["paste"]);
    expect(readFileSync(at("pasted"), "utf-8")).toBe(`${START}\n`);
    expect(readState("worker")?.status).toBe("processing");
  });

  it("is not pasted a second time, also when the user has written after it", async () => {
    await draft();
    await draft();
    show(readFileSync(at("screen"), "utf-8").replace("My answer:", "My answer: 好, but tomorrow"));
    await draft();
    expect(recorded("keys")).toEqual(["paste"]);
  });

  it("does not touch another text, or a dialog", async () => {
    await draft("half a sentence");
    await expect(draft()).rejects.toThrow("unsent text");
    show(dialog);
    await expect(draft()).rejects.toThrow("does not show its input box");
    expect(recorded("keys")).toEqual(["paste"]);
  });
});
