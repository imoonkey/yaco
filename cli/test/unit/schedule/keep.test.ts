/** The runs of a schedule with the real rule of `close.ts` and real state files. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionState } from "../../../src/lib/core/agent/model.ts";
import { deleteSession, readState, readStates, renameState, writeState } from "../../../src/lib/core/agent/session-state.ts";

const fake = vi.hoisted(() => ({ asking: new Set<string>() }));
vi.mock("../../../src/lib/core/agent/tmux.ts", () => ({ isAttached: () => false, checkSessionAlive: () => true }));
vi.mock("../../../src/lib/core/agent/providers/last-turn.ts", () => ({
  readLastTurn: async () => ({ answer: null, background: {} }),
  hasOpenQuestion: async ({ handle }: SessionState) => fake.asking.has(handle),
}));
vi.mock("../../../src/lib/core/schedule/close.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/schedule/close.ts")>()),
  closeSession: async (handle: string) => deleteSession(readState(handle)!),
}));
vi.mock("../../../src/lib/core/schedule/send.ts", () => ({ scheduledText: (text: string) => text, sendScheduled: async () => null }));
vi.mock("../../../src/lib/core/schedule/start.ts", () => ({
  startSession: async (provider: string, name: string, sessionPath: string, _prompt: string, resumedFrom?: string) => {
    const handle = resumedFrom ? `${name}-again` : name;
    const state = { handle, provider, sessionPath, pid: 1, sessionId: resumedFrom ?? `id-${handle}`, status: "idle", createdAt: `made-${handle}`, spawnedBy: "schedule", resumedFrom } as SessionState;
    writeState(state);
    return state;
  },
}));

vi.mock("../../../src/lib/core/agent/providers/index.ts", () => ({ getProvider: () => ({ output: { logExists: async () => true } }) }));

import { runSchedule } from "../../../src/lib/core/schedule/run.ts";
import { addSchedule, changeSchedule } from "../../../src/lib/core/schedule/store.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "yaco-schedule-keep-"));
  vi.stubEnv("YACO_HOME", home);
  vi.stubEnv("YACO_AGENT_SESSIONS_DIR", "");
  writeFileSync(join(home, "projects.json"), JSON.stringify([{ id: "demo", path: home }]));
  for (const dir of ["ui-state", "asks"]) mkdirSync(join(home, dir));
  fake.asking.clear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const schedule = (session: "new" | "same") =>
  addSchedule({ name: "w", project: "demo", provider: "claude", prompt: "look", cron: "0 * * * *", enabled: true, session });
const nameAt = (hour: number) => `w-1225-${String(hour).padStart(2, "0")}00`;
async function run(id: string, hours: number[]) {
  for (const hour of hours) await runSchedule(id, new Date(2026, 11, 25, hour, 0, 1));
}
const open = () => readStates().map(({ handle }) => handle).sort();

it("closes only the plain runs: a question, a pin under the old name and a message of the user keep theirs", async () => {
  const { id } = await schedule("new");
  await run(id, [0, 1, 2, 3, 4]);
  expect(open()).toEqual([nameAt(2), nameAt(3), nameAt(4)]);

  const ask = { sessionId: `id-${nameAt(2)}`, id: "q", at: "2026-12-25T09:00:00Z", question: "Merge?", options: [], otherwise: "no" };
  writeFileSync(join(home, "asks", `${ask.sessionId}.q.json`), JSON.stringify(ask));
  fake.asking.add(nameAt(3));
  writeFileSync(join(home, "ui-state", "pinned-sessions.json"), JSON.stringify({ demo: [nameAt(4)] }));
  renameState(nameAt(4), "kept");
  await run(id, [5]);
  writeState({ ...readState(nameAt(5))!, userAt: "2026-12-25T05:10:00Z" }); // As a plan that is refused with a text.
  await run(id, [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
  expect(open()).toEqual(["kept", nameAt(2), nameAt(3), nameAt(5), nameAt(16), nameAt(17), nameAt(18)].sort());
});

it("never closes the session of a `same` schedule, also with older runs and failed ones", async () => {
  const { id } = await schedule("new");
  await run(id, [0, 1, 2]);
  await changeSchedule(id, { session: "same" });
  await run(id, [3, 4, 5]);
  writeFileSync(join(home, "projects.json"), "[]");
  await run(id, [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
  writeFileSync(join(home, "projects.json"), JSON.stringify([{ id: "demo", path: home }]));
  await run(id, [18, 19]);
  expect(open()).toContain(nameAt(2));
  expect(open()).not.toContain(nameAt(18));
});

it("keeps a conversation that it opened again: the words of the user in it have no mark any more", async () => {
  const { id } = await schedule("same");
  await run(id, [0]);
  writeState({ ...readState(nameAt(0))!, userAt: "2026-12-25T00:10:00Z" });
  deleteSession(readState(nameAt(0))!); // The computer restarts.
  await run(id, [1]);
  await changeSchedule(id, { session: "new" });
  await run(id, [2, 3, 4, 5, 6]);
  expect(open()).toEqual([`${nameAt(0)}-again`, nameAt(4), nameAt(5), nameAt(6)].sort());
});
