/** The validation and the writers of `schedules.json`. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readSchedules, type ScheduleInput } from "../../../src/lib/core/schedule/model.ts";
import { addSchedule, changeSchedule, removeSchedule, writeScheduleJson } from "../../../src/lib/core/schedule/store.ts";

const originalHome = process.env["YACO_HOME"];
let root: string;
let home: string;
beforeAll(() => { root = mkdtempSync(join(tmpdir(), "yaco-schedule-store-")); });
afterAll(() => {
  if (originalHome === undefined) delete process.env["YACO_HOME"];
  else process.env["YACO_HOME"] = originalHome;
  rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  home = mkdtempSync(join(root, "case-"));
  process.env["YACO_HOME"] = home;
  writeFileSync(join(home, "projects.json"), JSON.stringify([{ id: "demo", path: "/demo" }]));
});

const INPUT: ScheduleInput = { name: "triage", project: "demo", provider: "codex", prompt: "look", cron: "0 9 * * 1-5", session: "new" as const, enabled: true };

describe("validation", () => {
  it.each([
    ["name", ""], ["name", "-x"], ["name", "a b"], ["name", "../x"], ["name", "a".repeat(41)], ["name", "a.b"], ["name", "00000000-0000-4000-8000-000000000001"],
    ["project", "none"], ["project", 3], ["provider", "shell"], ["provider", "none"],
    ["prompt", "  "], ["prompt", "--dangerous"], ["prompt", "a\0b"], ["prompt", "x".repeat(8193)], ["prompt", "'".repeat(2049)], ["prompt", "中".repeat(2731)],
    ["cron", "x"], ["cron", "0 0 30 2 *"], ["cron", "2020-01-01 09:00"], ["cron", null], ["enabled", "yes"],
  ])("refuses %s = %j", async (field, value) => {
    await expect(addSchedule({ ...INPUT, [field]: value })).rejects.toMatchObject({ code: "INVALID" });
    expect(await readSchedules()).toEqual([]);
  });

  it("takes a prompt at the limit", async () => {
    await addSchedule({ ...INPUT, prompt: "'".repeat(2048) });
  });
});

it("changes, turns off and deletes one whose date is over", async () => {
  const { id } = await addSchedule(INPUT);
  const file = join(home, "schedules.json");
  writeFileSync(file, JSON.stringify([{ ...INPUT, id, cron: "2020-01-01 09:00" }]));
  expect(await changeSchedule(id, { prompt: "new" })).toMatchObject({ prompt: "new", enabled: true });
  await expect(changeSchedule(id, { enabled: true })).rejects.toThrow("this time is over");
  expect(await changeSchedule(id, { enabled: false })).toMatchObject({ enabled: false });
  await removeSchedule(id);
  expect(await readSchedules()).toEqual([]);
});

describe("the file", () => {
  it("has a temporary name of its own for each of many writes at the same moment", async () => {
    const clock = vi.spyOn(process.hrtime, "bigint").mockReturnValue(1n);
    const file = join(home, "schedules.json");
    try {
      // The write refuses a name that is there already.
      await Promise.all(Array.from({ length: 200 }, (_, i) => writeScheduleJson(file, [i])));
    } finally {
      clock.mockRestore();
    }
    expect(JSON.parse(readFileSync(file, "utf-8"))).toHaveLength(1);
    expect(readdirSync(home).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("gives a new schedule a random UUID", async () => {
    const { id } = await addSchedule(INPUT);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("changes", () => {
  it("reads an old row whose name looks like an id", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    writeFileSync(join(home, "schedules.json"), JSON.stringify([{ ...INPUT, id, name: id }]));
    expect(await readSchedules()).toHaveLength(1);
  });

  it("changes only the given fields, by name or by id", async () => {
    const { id } = await addSchedule(INPUT);
    await changeSchedule("triage", { prompt: "new" });
    await changeSchedule(id, { cron: "0 8 * * *" });
    expect(await readSchedules()).toEqual([{ id, ...INPUT, prompt: "new", cron: "0 8 * * *" }]);
  });

  it("turns off a schedule whose project is gone, and does not turn it on", async () => {
    const { id } = await addSchedule(INPUT);
    writeFileSync(join(home, "projects.json"), "[]");
    await changeSchedule(id, { enabled: false });
    await expect(changeSchedule(id, { enabled: true })).rejects.toMatchObject({ code: "INVALID" });
    expect((await readSchedules())[0]!.enabled).toBe(false);
  });

  it("refuses a name that two schedules have, and an unknown one", async () => {
    const first = await addSchedule(INPUT);
    const second = await addSchedule(INPUT);
    await expect(removeSchedule("triage")).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining(second.id) });
    await expect(removeSchedule("other")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await removeSchedule(first.id);
    expect((await readSchedules()).map((s) => s.id)).toEqual([second.id]);
  });

  it("keeps the changes that two processes make at the same time", async () => {
    const store = JSON.stringify(join(import.meta.dirname, "../../../src/lib/core/schedule/store.ts"));
    const adds = (prefix: string) => new Promise<number | null>((resolve) => {
      const code = `const { addSchedule } = await import(${store});
        for (let i = 0; i < 15; i++) await addSchedule({ ...${JSON.stringify(INPUT)}, name: ${JSON.stringify(prefix)} + i });`;
      spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "inherit" }).on("exit", resolve);
    });
    expect(await Promise.all([adds("a"), adds("b")])).toEqual([0, 0]);
    expect(await readSchedules()).toHaveLength(30);
    expect(existsSync(join(home, "schedules.json.lock.d"))).toBe(false);
    expect(readFileSync(join(home, "schedules.json"), "utf-8")).toContain("b14");
  });
});
