/** Real CLI, wrapper and tmux; a stand-in for Claude. Each test has a machine of its own. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { KILL_SERVER } from "../../src/lib/core/agent/tmux-escape.ts";
import { isTmuxAvailable } from "../../src/lib/core/agent/tmux.ts";
import { crashWorld, type CrashWorld } from "../helpers/crash-world.ts";

const listed = async (world: CrashWorld) => ((await world.yaco(["list", "--reconcile"])).data as { name: string }[]).map(({ name }) => name).sort();
const restore = async (world: CrashWorld, ...args: string[]) => {
  const { status, data, error } = await world.yaco(["restore", ...args]);
  if (status !== 0) throw new Error(error);
  return Object.fromEntries((data as { handle: string }[]).map(({ handle, ...rest }) => [handle, rest])) as Record<string, { result: string; messaged?: true; reason?: string }>;
};
const lostNames = (world: CrashWorld) => world.lost().map(({ handle }) => handle).sort();
const agoIso = (ms: number) => new Date(Date.now() - ms).toISOString();
const HOUR = 3_600_000;
/** The status that the hooks give, not that of the start. */
const at = (world: CrashWorld, handle: string, status: string) => world.until(`${handle} is ${status}`, () => world.state(handle).status === status);

function scenario(name: string, run: (world: CrashWorld) => Promise<void>): void {
  (isTmuxAvailable() ? it.concurrent : it.skip)(name, async () => {
    const world = crashWorld();
    try { await run(world); } finally { await world.destroy(); }
  });
}

describe("a crash without a restore is as before", () => {
  for (const signal of ["SIGKILL", "SIGTERM"] as const) {
    scenario(`${signal} of tmux: no session is shown, and its name is free`, async (world) => {
      await Promise.all([world.start("idle"), world.start("busy", "work"), world.start("asks", "ask")]);
      await Promise.all([at(world, "busy", "processing"), at(world, "asks", "blocked")]);
      await world.crash(signal);
      expect(world.handles()).toEqual([]);
      expect(await listed(world)).toEqual([]);
      expect((await world.start("idle")).handle).toBe("idle");
    });
  }
});

describe("restore", () => {
  scenario("brings back what a crash ended, with its work, limits and parent, and nothing that somebody ended", async (world) => {
    const boss = await world.start("boss", "--model", "opus");
    await Promise.all([
      world.yaco(["start", "claude", "--name", "worker", "work", "--effort", "low"], { YACO_AGENT_HANDLE: "boss" }),
      world.start("asks", "ask"), world.start("killed"), world.start("by-hand"), world.start("quits"),
    ]);
    await Promise.all([at(world, "worker", "processing"), at(world, "asks", "blocked")]);
    world.change("worker", { parentSessionId: boss.sessionId });
    await world.yaco(["kill", "killed"]);
    world.tmux("kill-session", "-t", "=by-hand");
    world.tmux("send-keys", "-t", "=quits:", "/exit", "Enter");
    await world.until("the ends", () => world.handles().length === 3);
    await world.crash();
    expect(lostNames(world)).toEqual(["asks", "boss", "worker"]);

    const plan = await restore(world, "--dry-run");
    expect(plan).toEqual({ boss: { result: "would restore" }, worker: { result: "would restore", messaged: true }, asks: { result: "would restore", messaged: true } });
    expect(world.live()).toEqual([]);

    expect(await restore(world)).toEqual({ boss: { result: "restored" }, worker: { result: "restored", messaged: true }, asks: { result: "restored", messaged: true } });
    expect(world.live()).toEqual(["asks", "boss", "worker"]);
    expect(world.lost()).toEqual([]);
    expect(world.startsOf(boss.sessionId)[1]).toMatch(/^--dangerously-skip-permissions .*--resume \S+ --name boss --model opus$/);
    const worker = world.startsOf(`${world.id}-worker`)[1];
    expect(worker).toMatch(/--resume \S+ --name worker <yaco-message from="yaco-app">.*Check the state of your work.* --effort low$/);
    expect(world.startsOf(`${world.id}-asks`)[1]).toContain("Ask it again");
    expect(world.state("worker")).toMatchObject({ spawnedBy: "agent", parentSession: "boss", parentSessionId: boss.sessionId });
    expect(await restore(world)).toEqual({});
  });

  scenario("(b) after a restore, an end is an end", async (world) => {
    await Promise.all([world.start("a"), world.start("b"), world.start("c")]);
    await world.crash();
    await restore(world);
    await world.yaco(["kill", "a"]);
    world.tmux("send-keys", "-t", "=b:", "/exit", "Enter");
    await world.until("the ends", () => world.handles().join() === "c");
    await world.crash();
    expect(lostNames(world)).toEqual(["c"]);
  });

  scenario("(b) a kill of a lost session, and during its restore, is an end", async (world) => {
    await Promise.all([world.start("lost"), world.start("late"), world.start("other")]);
    await world.crash();
    expect((await world.yaco(["kill", "lost"])).status).toBe(0);
    writeFileSync(world.at("home", "slow"), "3");
    const running = restore(world, "late");
    await world.until("the start", () => world.live().includes("late"));
    expect((await world.yaco(["kill", "late"])).status).toBe(0);
    expect((await running)["late"]).toEqual({ result: "not restored", reason: "somebody ended it" });
    expect(lostNames(world)).toEqual(["other"]);
  });

  scenario("(b) a kill that the end of the machine cut off is an end", async (world) => {
    await Promise.all([world.start("a"), world.start("b")]);
    const body = readFileSync(world.file("a"), "utf-8");
    await world.crash();
    renameSync(world.at("yaco", "sessions", ".lost", `${world.id}-a.json`), world.file("a"));
    writeFileSync(world.file("a"), body);
    writeFileSync(world.at("yaco", "sessions", ".killing-a"), JSON.parse(body).createdAt);
    // The restore that had started it did not finish.
    writeFileSync(world.at("yaco", "sessions", ".lost", `${world.id}-a.json`), body);
    await listed(world);
    expect(lostNames(world)).toEqual(["b"]);
  });

  for (const from of ["outside", "a session that it ends"] as const) {
    scenario(`(b) the planned end of tmux, from ${from}, ends all agents`, async (world) => {
      const names = Array.from({ length: 10 }, (_, i) => `a${i}`);
      await Promise.all(names.map((name, i) => world.start(name, ...(i % 2 ? ["work"] : []))));
      const server = world.serverPid();
      world.tmux("kill-session", "-t", "=a0"); // Its wrapper still asks the server.
      if (from === "outside") world.tmux(KILL_SERVER);
      else world.tmux("new-session", "-d", "-s", "a-shell", `tmux ${KILL_SERVER}`);
      await world.until("the end of tmux", () => !world.isAlive(server));
      await world.until("the end of each agent", () => world.processes().length === 0);
      expect([world.handles(), lostNames(world)]).toEqual([[], []]);
    });
  }

  scenario("(b) a lone session on its server shows as crashed; by name it comes back", async (world) => {
    await world.start("only");
    world.tmux("kill-session", "-t", "=only");
    await world.until("the end", () => world.lost().length === 1);
    expect((await restore(world, "--auto"))["only"]?.reason).toContain("only session of its tmux server");
    expect(world.live()).toEqual([]);
    expect(world.state("only")).toMatchObject({ status: "crashed", notice: expect.stringMatching(/^Not restored: it was .* To resume it: `yaco agent restore only`$/) });
    expect(world.lost()).toEqual([]);
    expect(await restore(world, "only")).toEqual({ only: { result: "restored" } });
    expect(world.live()).toEqual(["only"]);
  });

  scenario("(b) a session that is ended behind the wrapper, while tmux lives, is an end", async (world) => {
    await Promise.all([world.start("a"), world.start("b")]);
    const pids = [world.panePid("a"), world.agentPid("a")];
    for (const pid of pids) process.kill(pid, "SIGKILL");
    await world.until("the end", () => !world.live().includes("a") && !pids.some(world.isAlive));
    expect(world.handles()).toContain("a");
    expect(await listed(world)).toEqual(["b"]);
    expect(world.lost()).toEqual([]);
  });

  scenario("(a) a conversation that runs elsewhere is not started, and two at once start it one time", async (world) => {
    const [one, two] = await Promise.all([world.start("one"), world.start("two")]);
    await world.crash();
    // A claude outside of yaco, as its process file tells.
    world.tmux("new-session", "-d", "-s", "plain", "-c", world.at("demo"), world.at("bin", "claude"), "--resume", one.sessionId);
    await world.until("the process", () => world.startsOf(one.sessionId).length === 2);
    await sleep(500);
    expect((await restore(world, "one"))["one"]).toMatchObject({ result: "waits", reason: expect.stringContaining("is open in process") });
    const [first, second] = await Promise.all([world.yaco(["restore", "two"]), world.yaco(["start", "claude", "--resume", two.sessionId, "--name", "mine"])]);
    expect(world.startsOf(two.sessionId)).toHaveLength(2);
    expect([first.data?.[0]?.result === "restored", second.status === 0].filter(Boolean)).toHaveLength(1);
    const late = await world.yaco(["start", "claude", "--resume", two.sessionId, "--name", "later"]);
    if (first.data?.[0]?.result === "restored") expect(late.error).toContain("has this conversation already");
  });

  scenario("(c) no answer of tmux is no crash: nothing moves and nothing starts", async (world) => {
    await Promise.all([world.start("a"), world.start("b", "work"), world.start("no-pid")]);
    world.change("no-pid", { pid: 2_000_000_000 });
    const before = world.handles().map((handle) => world.state(handle).createdAt);
    mkdirSync(world.at("slow-bin"));
    writeFileSync(world.at("slow-bin", "tmux"), "#!/bin/sh\nsleep 30\n", { mode: 0o755 });
    const slow = { PATH: `${world.at("slow-bin")}:${world.env.PATH}` };
    await world.yaco(["list", "--reconcile"], slow);
    // It finds no pane, but does not tell since when it runs.
    writeFileSync(world.at("slow-bin", "tmux"), "#!/bin/sh\n[ $1 = display-message ] && exec sleep 30\nexit 1\n", { mode: 0o755 });
    await world.yaco(["list", "--reconcile"], slow);
    world.change("no-pid", { pid: world.panePid("no-pid") });
    // Another socket sees no session at all, but their processes live.
    mkdirSync(world.at("other"));
    await world.yaco(["list", "--reconcile"], { TMUX_TMPDIR: world.at("other") });
    expect(world.lost()).toEqual([]);
    expect(world.handles().map((handle) => world.state(handle).createdAt)).toEqual(before);
    expect(await restore(world)).toEqual({});
  });

  scenario("(d) the last permission mode wins, and unknown flags do not start", async (world) => {
    writeFileSync(world.at("home", `mode-${world.id}-plan`), "plan");
    await Promise.all([world.start("plan", "work"), world.start("tab"), world.start("tools", "--disallowedTools", "Bash"), world.start("old")]);
    await world.until("the mode", () => world.state("plan").permissionMode === "plan");
    // Shift+Tab after the last hook: only the log tells it.
    const log = world.at("home", ".claude", "projects", world.at("demo").replace(/[^A-Za-z0-9]/g, "-"), `${world.id}-tab.jsonl`);
    writeFileSync(log, `${JSON.stringify({ type: "permission-mode", permissionMode: "auto" })}\n${JSON.stringify({ type: "cost-state" })}\n`);
    // It went to plan after its last prompt, which only a hook tells.
    writeFileSync(log.replace("-tab.", "-plan."), `${JSON.stringify({ type: "permission-mode", permissionMode: "acceptEdits" })}\n`);
    const { startFlags: _, ...old } = world.state("old");
    writeFileSync(world.file("old"), JSON.stringify(old));
    await world.crash();
    const outcomes = await restore(world, "--auto");
    expect(outcomes["plan"]?.result).toBe("restored");
    expect(world.startsOf(`${world.id}-plan`)[1]).toMatch(/<\/yaco-message> --permission-mode plan$/);
    expect(world.startsOf(`${world.id}-plan`)[1]).not.toContain("--dangerously");
    expect(world.startsOf(`${world.id}-tab`)[1]).toMatch(/--name tab --permission-mode auto$/);
    for (const name of ["tools", "old"]) {
      expect(outcomes[name]?.reason).toContain("does not know the permissions");
      expect(world.state(name)).toMatchObject({ status: "crashed", notice: expect.not.stringContaining("yaco agent restore") });
    }
    expect((await restore(world, "tools"))["tools"]?.result).toBe("not restored");
    expect(world.live()).toEqual(["plan", "tab"]);
  });

  scenario("(e) a start that fails is tried three times, then the session shows as crashed", async (world) => {
    await Promise.all([world.start("a", "work"), world.start("b")]);
    await world.crash();
    writeFileSync(world.at("home", "refuse"), "");
    for (let pass = 0; pass < 3; pass++) {
      expect((await restore(world, "--auto"))["a"]?.reason).toContain("not signed in");
      expect(lostNames(world)).toEqual(["a", "b"]);
    }
    expect((await restore(world, "--auto"))["a"]?.reason).toContain("3 starts");
    expect(world.startsOf(`${world.id}-a`)).toHaveLength(4);
    expect(world.state("a")).toMatchObject({ status: "crashed", notice: expect.stringMatching(/3 starts .* `yaco agent restore a`$/) });
    expect(await restore(world, "--auto")).toEqual({});
  });

  scenario("(e) restores that crash again are counted too, and keep the open work", async (world) => {
    await Promise.all([world.start("a", "work"), world.start("b")]);
    await at(world, "a", "processing");
    for (let round = 0; round < 3; round++) {
      await world.crash();
      expect((await restore(world, "--auto"))["a"]).toEqual({ result: "restored", messaged: true });
      await at(world, "a", "processing");
    }
    await world.crash();
    expect((await restore(world, "--auto"))["a"]?.reason).toContain("3 starts");
    expect(world.live()).toEqual([]);
  });

  scenario("a crash during a restore loses nothing", async (world) => {
    await Promise.all([world.start("a", "work"), world.start("b")]);
    await at(world, "a", "processing");
    await world.crash();
    writeFileSync(world.at("home", "slow"), "10");
    const running = world.yaco(["restore"]);
    await world.until("the start", () => world.live().includes("a"));
    await world.crash();
    renameSync(world.at("home", "slow"), world.at("home", "not-slow"));
    await running;
    await listed(world);
    expect(world.handles().length + world.lost().length).toBe(2);
    // An agent of that restore can outlive the crash. Its conversation waits for its end.
    await world.until("the end of each agent", () => !world.processes().some((line) => line.includes(`${world.id}-a`)));
    const outcomes = await restore(world);
    if (world.live().includes("b") && !outcomes["b"]) delete outcomes["b"];
    expect(outcomes["a"]).toEqual({ result: "restored", messaged: true });
    expect(world.live()).toEqual(["a", "b"]);
  });

  scenario("(c) while tmux does not answer, nothing starts", async (world) => {
    await Promise.all([world.start("a"), world.start("b")]);
    await world.crash();
    mkdirSync(world.at("slow-bin"));
    writeFileSync(world.at("slow-bin", "tmux"), "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });
    const { data } = await world.yaco(["restore", "a"], { PATH: `${world.at("slow-bin")}:${world.env.PATH}` });
    expect(data).toEqual([{ handle: "a", result: "waits", reason: expect.stringContaining("tmux does not answer") }]);
    expect(world.startsOf(`${world.id}-a`)).toHaveLength(1);
    expect(lostNames(world)).toEqual(["a", "b"]);
  });

  scenario("a start with the name of a lost session, before any reconcile, does not lose its conversation", async (world) => {
    await Promise.all([world.start("a", "work"), world.start("b")]);
    await at(world, "a", "processing");
    const body = readFileSync(world.file("a"), "utf-8");
    await world.crash();
    renameSync(world.at("yaco", "sessions", ".lost", `${world.id}-a.json`), world.file("a"));
    writeFileSync(world.file("a"), body);
    expect((await world.start("a", "--resume", "another-id")).handle).toBe("a");
    expect(world.lost().find(({ handle }) => handle === "a")?.sessionId).toBe(`${world.id}-a`);
  });

  scenario("an idle session with a background command gets a message, one without gets none", async (world) => {
    const [waits] = await Promise.all([world.start("waits"), world.start("rests")]);
    await Promise.all([at(world, "waits", "idle"), at(world, "rests", "idle")]);
    mkdirSync(world.at("yaco", "running", "waits"), { recursive: true });
    writeFileSync(world.at("yaco", "running", "waits", "background.json"), JSON.stringify({
      createdAt: waits.createdAt, logId: waits.sessionId, isComplete: true,
      tasks: [{ id: "t1", kind: "shell", since: { size: 0, time: Date.now() } }],
    }));
    await world.crash();
    await listed(world);
    expect(await restore(world)).toEqual({ waits: { result: "restored", messaged: true }, rests: { result: "restored" } });
  });

  scenario("a restore and other starts at once found one tmux server", async (world) => {
    await Promise.all([world.start("a"), world.start("b", "work")]);
    await world.crash();
    await Promise.all([restore(world), world.start("c"), world.start("d")]);
    expect(world.live()).toEqual(["a", "b", "c", "d"]);
    expect(world.lost()).toEqual([]);
  });

  scenario("(f) old work gets no message, and an old loss does not come back by itself", async (world) => {
    await Promise.all([world.start("day-old", "work"), world.start("lost-long-ago"), world.start("new", "work")]);
    await Promise.all([at(world, "day-old", "processing"), at(world, "new", "processing")]);
    world.change("day-old", { statusEnteredAt: agoIso(25 * HOUR) });
    await world.start("compacts");
    world.change("compacts", { status: "processing", beforeCompact: {} });
    world.change("lost-long-ago", { lostAt: agoIso(25 * HOUR) });
    await world.crash();
    expect(await restore(world, "--auto")).toEqual({ "day-old": { result: "restored" }, compacts: { result: "restored" }, new: { result: "restored", messaged: true } });
    expect(lostNames(world)).toEqual(["lost-long-ago"]);
  });

  scenario("a machine that lost its power: the reconcile finds the files, also when another process has the PID", async (world) => {
    await Promise.all([world.start("a"), world.start("b", "work")]);
    await at(world, "b", "processing");
    const files = world.handles().map((handle) => [handle, readFileSync(world.file(handle), "utf-8")] as const);
    await world.crash();
    for (const { sessionId } of world.lost()) await world.yaco(["kill", sessionId.split("-").at(-1)!]);
    for (const [handle, body] of files) writeFileSync(world.file(handle), body);
    world.change("a", { createdAt: "2020-01-01T00:00:00.000Z", pid: process.pid });
    expect(await listed(world)).toEqual([]);
    expect(lostNames(world)).toEqual(["a", "b"]);
    expect(Object.values(await restore(world, "--auto")).map(({ result }) => result)).toEqual(["restored", "restored"]);
  });

  scenario("a session that waits at its first screen is shown as it is, and is not started again", async (world) => {
    await Promise.all([world.start("a", "work"), world.start("b")]);
    await at(world, "a", "processing");
    await world.crash();
    writeFileSync(world.at("home", "dialog"), "");
    expect((await restore(world, "a"))["a"]).toEqual({ result: "waits", reason: "it waits for you at its first screen" });
    expect((await restore(world, "a"))["a"]).toEqual({ result: "waits", reason: '"a" has its conversation' });
    expect(world.startsOf(`${world.id}-a`)).toHaveLength(2);
    expect(world.lost().find(({ handle }) => handle === "a")?.status).toBe("processing");
    expect(await listed(world)).toEqual(["a"]);
    world.tmux("new-session", "-d", "-s", "keeps-tmux");
    world.tmux("kill-session", "-t", "=a");
    await world.until("the end", () => world.handles().length === 0);
    expect(lostNames(world)).toEqual(["b"]);
  });

  scenario("Codex: a conversation comes back, also idle, and is not opened beside its own process", async (world) => {
    const [work, silent] = await Promise.all([world.startCodex("work", "do it", "-c", "a=b"), world.startCodex("silent"), world.start("c")]);
    await at(world, "work", "processing");
    const { sessionId } = world.state("work");
    expect(silent.sessionId).toContain("pending");
    await world.crash();
    expect(lostNames(world)).toEqual(["c", "work"]);
    world.tmux("new-session", "-d", "-s", "plain", "-c", world.at("demo"), world.at("bin", "codex"), "resume", sessionId);
    await world.until("the process", () => world.startsOf(sessionId).length === 2);
    await sleep(300);
    expect((await restore(world, "work"))["work"]?.reason).toContain("is open in process");
    world.tmux("kill-session", "-t", "=plain");
    expect(await restore(world)).toEqual({ work: { result: "restored", messaged: true }, c: { result: "restored" } });
    expect(world.startsOf(sessionId)[2]).toMatch(new RegExp(`--yolo resume ${sessionId} .* -c a=b$`));
    expect(work.handle).toBe("work");
  });

  scenario("a renamed session comes back with its name, and its unread answer stays", async (world) => {
    await Promise.all([world.start("before"), world.start("other")]);
    expect((await world.yaco(["rename", "before", "after"])).status).toBe(0);
    const shown = { statusEnteredAt: agoIso(HOUR), notice: "done", userAt: agoIso(2 * HOUR), idleReason: "limit" };
    world.change("after", shown);
    await world.crash();
    expect(Object.keys(await restore(world)).sort()).toEqual(["after", "other"]);
    expect(world.state("after")).toMatchObject({ status: "idle", ...shown });
    expect(existsSync(world.file("before"))).toBe(false);
  });
});

/** A shutdown sends its signals to all at once, and they end in any order. */
describe("the order of the ends", () => {
  type Ends = (world: CrashWorld) => Promise<unknown>;
  const tmuxEnds = (world: CrashWorld) => process.kill(world.serverPid(), "SIGTERM");
  const agentEnds = (world: CrashWorld) => process.kill(world.agentPid("a"), "SIGTERM");
  const wrapperEnds = (world: CrashWorld) => process.kill(world.panePid("a"), "SIGTERM");
  const agentFails = (world: CrashWorld) => process.kill(world.agentPid("a"), "SIGKILL");
  /** The wrapper asks tmux for 0.4 s, so nothing slow comes between the two. */
  const thenTmux = (first: (world: CrashWorld) => unknown): Ends => async (world) => {
    const server = world.serverPid();
    first(world);
    await sleep(150);
    process.kill(server, "SIGTERM");
  };
  const orders: [string, Ends, "lost" | "gone" | "crashed"][] = [
    ["all at once", async (w) => { agentEnds(w); wrapperEnds(w); tmuxEnds(w); }, "lost"],
    ["the agent, then tmux", thenTmux(agentEnds), "lost"],
    ["the wrapper, then tmux", thenTmux(wrapperEnds), "lost"],
    ["the agent with an error, then tmux", thenTmux(agentFails), "lost"],
    ["the agent, and tmux lives", async (w) => { agentEnds(w); }, "gone"],
    ["the wrapper, and tmux lives", async (w) => { wrapperEnds(w); }, "gone"],
    ["the agent with an error, and tmux lives", async (w) => { agentFails(w); }, "crashed"],
  ];
  for (const [name, ends, result] of orders) {
    scenario(`${name}: ${result}`, async (world) => {
      await Promise.all([world.start("a", "work"), world.start("b")]);
      await at(world, "a", "processing");
      const wrapper = world.panePid("a");
      await ends(world);
      await world.until("the end of its wrapper", () => !world.isAlive(wrapper), 15_000);
      expect(world.lost().some(({ handle }) => handle === "a")).toBe(result === "lost");
      expect(world.handles().includes("a")).toBe(result === "crashed");
      if (result === "lost") expect(world.lost().find(({ handle }) => handle === "a")!.status).toBe("processing");
      if (result === "crashed") expect(world.state("a").status).toBe("crashed");
    });
  }
});
