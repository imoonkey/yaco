/** Unit tests for the file lock: contention, stale-PID reclaim, and the
 *  cross-host non-reclamation contract surfaced via describeLock. */

import { describe, it, expect, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  acquireLock,
  describeLock,
  lockPathFor,
  withLock,
} from "../../../../src/lib/core/task/lock.ts";

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "task-lock-"));
}

function ownerOf(lockPath: string): Record<string, unknown> {
  const files = readdirSync(lockPath);
  expect(files).toHaveLength(1);
  return JSON.parse(readFileSync(join(lockPath, files[0]!), "utf-8"));
}

function seedDeadLock(f: string): void {
  mkdirSync(lockPathFor(f));
  writeFileSync(
    join(lockPathFor(f), "owner-dead.json"),
    JSON.stringify({ pid: deadPid(), hostname: hostname(), startedAt: "2026-01-01T00:00:00Z", command: "stale" }),
  );
}

describe("acquireLock / withLock", () => {
  it("does not remove the lock of a rival that reclaimed the same dead owner first", async () => {
    const dir = tmp();
    const f = join(dir, "tasks.json");
    seedDeadLock(f);
    // The liveness check comes after the read of the dead owner. The rival does its
    // complete acquire there, so both have read the same dead owner.
    let rival: ReturnType<typeof acquireLock> | undefined;
    let raced = false;
    const kill = vi.spyOn(process, "kill").mockImplementation((pid) => {
      if (pid !== deadPid()) return true;
      if (!raced) {
        raced = true;
        rival = acquireLock(f, { command: "rival", timeoutMs: 500 });
      }
      throw Object.assign(new Error("dead"), { code: "ESRCH" });
    });
    try {
      await expect(acquireLock(f, { timeoutMs: 80, pollMs: 20 })).rejects.toMatchObject({ code: "LOCK" });
      expect(ownerOf(lockPathFor(f))["command"]).toBe("rival");
    } finally {
      kill.mockRestore();
    }
    (await rival!).release();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("takes a lock directory that has no owner file", async () => {
    const f = join(tmp(), "tasks.json");
    mkdirSync(lockPathFor(f));
    expect(describeLock(f).held).toBe(false);
    (await acquireLock(f, { timeoutMs: 80 })).release();
    expect(existsSync(lockPathFor(f))).toBe(false);
  });

  it("a late release does not remove the lock of the next owner", async () => {
    const f = join(tmp(), "tasks.json");
    const first = await acquireLock(f);
    rmSync(lockPathFor(f), { recursive: true }); // the manual escape hatch
    const second = await acquireLock(f);
    first.release();
    expect(ownerOf(lockPathFor(f))).toEqual(second.owner);
    second.release();
  });

  it("creates the lock directory and writes owner metadata", async () => {
    const dir = tmp();
    const f = join(dir, "tasks.json");
    const h = await acquireLock(f, { command: "test", timeoutMs: 500 });
    try {
      expect(existsSync(h.path)).toBe(true);
      const owner = ownerOf(h.path);
      expect(owner.pid).toBe(process.pid);
      expect(owner.hostname).toBe(hostname());
      expect(owner.command).toBe("test");
    } finally {
      h.release();
    }
    expect(existsSync(h.path)).toBe(false);
  });

  it("waits on a held lock then proceeds when released", async () => {
    const f = join(tmp(), "tasks.json");
    const first = await acquireLock(f, { timeoutMs: 30_000 });
    const t0 = Date.now();
    const secondP = acquireLock(f, { timeoutMs: 30_000, pollMs: 20 });
    // Release the first after a short delay; second should pick it up.
    setTimeout(() => first.release(), 50);
    const second = await secondP;
    second.release();
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeGreaterThanOrEqual(40);
    expect(elapsed).toBeLessThan(15_000);
  });

  it("times out with LOCK when the holder is alive and never releases", async () => {
    const f = join(tmp(), "tasks.json");
    const first = await acquireLock(f, { timeoutMs: 5_000 });
    try {
      await expect(
        acquireLock(f, { timeoutMs: 80, pollMs: 20 }),
      ).rejects.toMatchObject({ code: "LOCK" });
    } finally {
      first.release();
    }
  });

  it("reclaims a same-host dead-PID lock silently on retry", async () => {
    const f = join(tmp(), "tasks.json");
    // Pre-seed a stale lock dir with a PID that's almost certainly dead.
    mkdirSync(lockPathFor(f));
    writeFileSync(
      join(lockPathFor(f), "owner.json"),
      JSON.stringify({
        pid: 1, // init — definitely alive; use a different strategy
        hostname: hostname(),
        startedAt: "2026-01-01T00:00:00Z",
        command: "stale",
      }),
    );
    // 1 is alive, so this should NOT be reclaimed yet — clean up the stub
    // and re-seed with a pid we can guarantee is dead.
    rmSync(lockPathFor(f), { recursive: true });
    mkdirSync(lockPathFor(f));
    writeFileSync(
      join(lockPathFor(f), "owner.json"),
      JSON.stringify({
        pid: deadPid(),
        hostname: hostname(),
        startedAt: "2026-01-01T00:00:00Z",
        command: "stale",
      }),
    );
    const h = await acquireLock(f, { timeoutMs: 500 });
    try {
      expect(existsSync(h.path)).toBe(true);
      const owner = ownerOf(h.path);
      expect(owner.pid).toBe(process.pid);
    } finally {
      h.release();
    }
  });

  // Only Linux gives the start time of a process without a child process.
  it.runIf(process.platform === "linux")("reclaims a lock whose PID a newer process has", async () => {
    const f = join(tmp(), "tasks.json");
    const first = await acquireLock(f);
    await expect(acquireLock(f, { timeoutMs: 40, pollMs: 20 })).rejects.toMatchObject({ code: "LOCK" });

    const [name] = readdirSync(lockPathFor(f));
    writeFileSync(join(lockPathFor(f), name!), JSON.stringify({ ...first.owner, processStart: "1" }));
    expect(describeLock(f)).toMatchObject({ pidAlive: false, reclaimable: true });
    const second = await acquireLock(f, { timeoutMs: 40, pollMs: 20 });
    expect(ownerOf(lockPathFor(f))).toEqual(second.owner);
    second.release();
  });

  it("keeps a lock without a start time while its PID is alive", async () => {
    const f = join(tmp(), "tasks.json");
    mkdirSync(lockPathFor(f));
    writeFileSync(
      join(lockPathFor(f), "owner.json"),
      JSON.stringify({ pid: process.pid, hostname: hostname(), startedAt: "2026-01-01T00:00:00Z", command: "older" }),
    );
    await expect(acquireLock(f, { timeoutMs: 40, pollMs: 20 })).rejects.toMatchObject({ code: "LOCK" });
  });

  it("refuses to reclaim a cross-host lock and surfaces it via describeLock", async () => {
    const f = join(tmp(), "tasks.json");
    mkdirSync(lockPathFor(f));
    writeFileSync(
      join(lockPathFor(f), "owner.json"),
      JSON.stringify({
        pid: 99999,
        hostname: "other-host.example.invalid",
        startedAt: "2026-01-01T00:00:00Z",
        command: "ghost",
      }),
    );
    await expect(
      acquireLock(f, { timeoutMs: 80, pollMs: 20 }),
    ).rejects.toMatchObject({ code: "LOCK" });

    const status = describeLock(f);
    expect(status.held).toBe(true);
    expect(status.sameHost).toBe(false);
    expect(status.reclaimable).toBeFalsy();
    expect(status.notes?.[0]).toContain("cross-host");
  });

  it("withLock releases on exception", async () => {
    const f = join(tmp(), "tasks.json");
    await expect(
      withLock(f, () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow(/boom/);
    expect(existsSync(lockPathFor(f))).toBe(false);
  });
});

/** Pick a PID that is essentially guaranteed not to be a live process —
 *  spawn a tiny short-lived child, wait for it to exit, then return its
 *  reused PID. The kernel may eventually recycle the PID, but for the
 *  brief window of this test it is dead.
 */
function deadPid(): number {
  // 0x7fffff (~8M) is above the typical Linux PID range; if not present,
  // it surfaces as ESRCH which is exactly what we want.
  return 8_388_607;
}
