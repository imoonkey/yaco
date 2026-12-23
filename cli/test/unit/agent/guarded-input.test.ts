/** No key goes to an unseen dialog. The real commands run over a fake tmux that shows a
 *  recorded screen and records each key; the state file says `processing` or `idle`
 *  the whole time, as it does after the first of two dialogs was answered. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { interrupt } from "../../../src/commands/agent/interrupt.ts";
import { rename } from "../../../src/commands/agent/rename.ts";
import { sendExclusive } from "../../../src/commands/agent/send.ts";
import { sendKeysWhenInputEmpty, waitForInputEmptyThenSend } from "../../../src/lib/core/agent/guarded-input.ts";
import { readState, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";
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

const ENV = { ...process.env };
let dir: string;
const at = (name: string) => join(dir, name);
/** The keys that reached the pane, and the helpers that were started. */
const recorded = (name: string) => (existsSync(at(name)) ? readFileSync(at(name), "utf-8").trim().split("\n") : []);
const show = (text: string) => writeFileSync(at("screen"), text);
/** The screen after the next `paste-buffer`, or with `capture` after the next look. */
const showAfter = (event: "paste" | "capture", text: string) => writeFileSync(at(`screen-after-${event}`), text);

const STATE: SessionState = {
  handle: "worker", provider: "claude", sessionPath: "/tmp/guarded-input", pid: 1, sessionId: "s",
  status: "processing", createdAt: "2026-12-23T00:00:00.000Z",
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-guard-"));
  writeFileSync(at("tmux"), `#!/bin/sh
cd "${dir}"
next() { [ -e "screen-after-$1" ] && mv "screen-after-$1" screen; }
case "$1" in
  capture-pane) cat screen; next capture ;;
  paste-buffer) echo paste >> keys; next paste ;;
  send-keys) for key in "$@"; do last=$key; done; echo "$last" >> keys ;;
  load-buffer) cat > /dev/null ;;
esac
exit 0
`);
  writeFileSync(at("yaco"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/queued.part"; mv "${dir}/queued.part" "${dir}/queued"\n`);
  for (const name of ["tmux", "yaco"]) chmodSync(at(name), 0o755);
  Object.assign(process.env, {
    PATH: `${dir}:${ENV["PATH"]}`, YACO_AGENT_SESSIONS_DIR: dir, YACO_HOME: dir, YACO_PATH: at("yaco"),
  });
});
afterEach(() => {
  process.env = { ...ENV };
  rmSync(dir, { recursive: true, force: true });
});

/** The arguments of the detached helper. Wait for it: it writes into the test folder. */
const queued = () => vi.waitFor(() => {
  const args = recorded("queued");
  expect(args).not.toEqual([]);
  return args;
});

const CONFLICT = expect.objectContaining({ code: "CONFLICT" });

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

  describe("with a dialog that opens on the way", () => {
    beforeEach(() => show(box));

    it("send pastes no second line and presses no Enter", async () => {
      showAfter("paste", dialog);
      await expect(sendExclusive("worker", "one\ntwo")).rejects.toEqual(CONFLICT);
      expect(recorded("keys")).toEqual(["paste"]);
    });

    it("send presses no Enter after the last line", async () => {
      showAfter("paste", dialog);
      await expect(sendExclusive("worker", "one")).rejects.toThrow("the text can be in the terminal");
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

  it("types when the box is open", async () => {
    show(box);
    await sendExclusive("worker", "one\ntwo");
    expect(await interrupt("worker")).toBe(true);
    expect(sendKeysWhenInputEmpty(state, "/rename worker")).toBe("sent");
    expect(recorded("keys")).toEqual(["paste", "paste", "Enter", "Escape", "paste", "Enter"]);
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
  // The first `has-session` is the start of the send, the second is the rollback.
  writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8")
    .replace('case "$1" in', 'case "$1" in\n  has-session) [ -e seen ] && cp newer.json worker.json; touch seen ;;'));
  show(box);
  showAfter("paste", dialog);
  await expect(sendExclusive("worker", "one")).rejects.toEqual(CONFLICT);
  expect(readState("worker")).toEqual(newer);
});

describe("a Stop", () => {
  beforeEach(() => show(PROVIDERS[0]!.box));

  it.each(["idle", "blocked", "starting", "crashed"] as const)("does nothing while %s", async (status) => {
    writeState({ ...STATE, status });
    expect(await interrupt("worker")).toBe(false);
    expect(recorded("keys")).toEqual([]);
  });

  it("reads the status again after a send that held the lock", async () => {
    writeState(STATE);
    const other = await acquireLock(at(".send-worker"));
    const stopped = interrupt("worker");
    writeState({ ...STATE, status: "blocked", blockReason: "question" });
    other.release();
    expect(await stopped).toBe(false);
    expect(recorded("keys")).toEqual([]);
  });

  it("does nothing when the turn ends during the look", async () => {
    writeState(STATE);
    show("");
    // The hook of the end of the turn runs between the first look and the second.
    writeFileSync(at("tmux"), readFileSync(at("tmux"), "utf-8").replace("cat screen;", `sed -i s/processing/idle/ worker.json;`));
    expect(await interrupt("worker")).toBe(false);
    expect(recorded("keys")).toEqual([]);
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
