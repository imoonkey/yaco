/** Unit tests for the on-disk store: byte-format parity with Python output,
 *  and the invariants the asynchronous chunked reader has to keep — the file
 *  order, the merge order, and *which* error a broken tree reports. */

import { describe, it, expect } from "vitest";
import {
  chmodSync, closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { loadTaskStore, loadTasks, validateGraph } from "../../../../src/lib/core/task/index.ts";
import { lastGoodPath } from "../../../../src/lib/core/paths/last-good.ts";
import { saveTaskStore, saveTasks, sourceForNewTask } from "../../../../src/lib/core/task/store.ts";

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "task-store-"));
}

function writeGraph(path: string, graph: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(graph));
}

const task = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  parent: null,
  depends: [],
  state: "ready",
  title: "t",
  description: "d",
  acceptCriteria: "ok",
  ...over,
});

describe("loadTasks / saveTasks", () => {
  it("round-trips an empty graph as {}", async () => {
    const f = join(tmp(), "tasks.json");
    saveTasks(f, {});
    expect(readFileSync(f, "utf-8")).toBe("{}\n");
    expect(await loadTasks(f)).toEqual({});
  });

  it("preserves Python-style 2-space indent and final newline", () => {
    const f = join(tmp(), "tasks.json");
    saveTasks(f, {
      x: { parent: null, depends: [], state: "ready", title: "t", description: "d" },
    });
    const body = readFileSync(f, "utf-8");
    expect(body.endsWith("\n")).toBe(true);
    expect(body).toContain('\n  "x": {');
    expect(body).toContain('\n    "parent": null,');
    expect(body).toContain('\n    "depends": [],');
  });

  it("returns {} for a missing file", async () => {
    expect(await loadTasks(join(tmp(), "nonexistent.json"))).toEqual({});
  });

  it("throws INVALID on malformed JSON", async () => {
    const f = join(tmp(), "bad.json");
    writeFileSync(f, "{ not json", "utf-8");
    await expect(loadTasks(f)).rejects.toThrow(/not valid JSON/);
  });

  it.each(["", "\0".repeat(20), '{"a": {"title": "x'])("never writes over a damaged file: %j", async (text) => {
    const f = join(tmp(), "tasks.json");
    writeFileSync(f, text);
    await expect(loadTasks(f)).rejects.toMatchObject({ code: "INVALID" });
    expect(() => saveTasks(f, {})).toThrow(/not valid JSON/);
    expect(readFileSync(f, "utf-8")).toBe(text);
  });

  it("keeps the text before the last change, and names it when the file is damaged", async () => {
    const f = join(tmp(), "tasks.json");
    const graph = (title: string) => ({ x: { parent: null, depends: [], state: "ready" as const, title, description: "d" } });
    saveTasks(f, graph("one"));
    saveTasks(f, graph("two"));
    writeFileSync(f, "");
    const { message } = await loadTasks(f).then(() => new Error("no error"), (error: Error) => error);
    const copy = /last change, at \S+, is (.+)$/.exec(message)?.[1];
    expect(JSON.parse(readFileSync(copy!, "utf-8"))).toEqual(graph("one"));
  });

  it("throws IO — not {} — when the path exists but cannot be read as a file", async () => {
    // ENOENT is the one "no tasks here" answer; every other failure is real.
    const dir = tmp();
    await expect(loadTasks(dir)).rejects.toMatchObject({ code: "IO" });
  });
});

describe("loadTaskStore", () => {
  it("recursively reads tasks.json files and defaults workset", async () => {
    const root = tmp();
    writeGraph(join(root, "tasks", "tasks.json"), { root: task({ title: "r" }) });
    writeGraph(join(root, "tasks", "cli", "tasks.json"), {
      child: task({ parent: "root", title: "c", workset: "backlog" }),
    });

    const store = await loadTaskStore(join(root, "tasks"));
    expect(Object.keys(store.tasks).sort()).toEqual(["child", "root"]);
    expect(store.tasks.root!.workset).toBe("active");
    expect(store.tasks.child!.workset).toBe("backlog");
  });

  it("accepts a single tasks file as the tasks path", async () => {
    const root = tmp();
    const file = join(root, "tasks.json");
    writeGraph(file, { x: task() });
    const store = await loadTaskStore(file);
    expect(store.files).toEqual([file]);
    expect(Object.keys(store.tasks)).toEqual(["x"]);
  });

  it("returns an empty store for an absent tasks path", async () => {
    const store = await loadTaskStore(join(tmp(), "nope"));
    expect(store.files).toEqual([]);
    expect(store.tasks).toEqual({});
  });

  it("rejects duplicate task ids across files", async () => {
    const root = tmp();
    const graph = { x: { parent: null, depends: [], state: "ready" } };
    writeGraph(join(root, "tasks", "tasks.json"), graph);
    writeGraph(join(root, "tasks", "other", "tasks.json"), graph);
    await expect(loadTaskStore(join(root, "tasks"))).rejects.toThrow(/duplicate task id 'x'/);
  });

  it("orders files and merges tasks by sorted path, past the concurrency width", async () => {
    // More files than one chunk, so a reader that merged in completion order
    // rather than file order would scramble both `files` and the graph.
    const root = tmp();
    const tasksRoot = join(root, "tasks");
    const ids = Array.from({ length: 40 }, (_, i) => `t${String(i).padStart(2, "0")}`);
    for (const id of ids) writeGraph(join(tasksRoot, id, "tasks.json"), { [id]: task() });

    const store = await loadTaskStore(tasksRoot);
    expect(store.files).toEqual(ids.map((id) => join(tasksRoot, id, "tasks.json")));
    expect(Object.keys(store.tasks)).toEqual(ids);
  });

  it("reports the first broken file in path order, not the first to fail in time", async () => {
    // Both live in the same chunk and both reject; `Promise.all` would surface
    // whichever the disk finished first.
    const root = tmp();
    const tasksRoot = join(root, "tasks");
    writeGraph(join(tasksRoot, "a", "tasks.json"), { a: task() });
    mkdirSync(join(tasksRoot, "b"), { recursive: true });
    writeFileSync(join(tasksRoot, "b", "tasks.json"), "{ not json");
    mkdirSync(join(tasksRoot, "c"), { recursive: true });
    writeFileSync(join(tasksRoot, "c", "tasks.json"), "[]");

    for (let attempt = 0; attempt < 5; attempt++) {
      await expect(loadTaskStore(tasksRoot)).rejects.toThrow(
        new RegExp(`${join(tasksRoot, "b", "tasks.json")} is not valid JSON`),
      );
    }
  });

  it.each(["{ not json", "[]", '{"a":null}', '{"a":{"depends":"b"}}'])("names the last good copy for %s", async (damaged) => {
    const file = join(tmp(), "tasks.json");
    saveTasks(file, {});
    saveTasks(file, { a: { parent: null, depends: [], state: "ready" } });
    writeFileSync(file, damaged);
    await expect(loadTaskStore(file)).rejects.toThrow(lastGoodPath(file));
  });

  it("surfaces an unreadable directory as IO", async () => {
    const root = tmp();
    const tasksRoot = join(root, "tasks");
    const walled = join(tasksRoot, "walled");
    mkdirSync(walled, { recursive: true });
    chmodSync(walled, 0o000);
    try {
      await expect(loadTaskStore(tasksRoot)).rejects.toMatchObject({ code: "IO" });
    } finally {
      chmodSync(walled, 0o755);
    }
  });

  it("names the deepest-first unreadable directory, as the walk order decides", async () => {
    // Depth-first over sorted entries: `a/deep` is reached while descending
    // into `a`, before `b` is looked at. A breadth-first walk would name `b`,
    // which is a different CLI error and a different HTTP failure body.
    const root = tmp();
    const tasksRoot = join(root, "tasks");
    const deep = join(tasksRoot, "a", "deep");
    const shallow = join(tasksRoot, "b");
    mkdirSync(deep, { recursive: true });
    mkdirSync(shallow, { recursive: true });
    chmodSync(deep, 0o000);
    chmodSync(shallow, 0o000);
    try {
      await expect(loadTaskStore(tasksRoot)).rejects.toThrow(
        new RegExp(`failed to read tasks directory ${deep}`),
      );
    } finally {
      chmodSync(deep, 0o755);
      chmodSync(shallow, 0o755);
    }
  });

  it("reports an uninspectable tasks path as IO rather than as an empty graph", async () => {
    // Absence is the only failure that means "no task graph yet". A permission
    // wall answering `{}` is how a server returns 200 over a broken disk.
    const root = tmp();
    const parent = join(root, "locked");
    mkdirSync(join(parent, "tasks"), { recursive: true });
    chmodSync(parent, 0o000);
    try {
      await expect(loadTaskStore(join(parent, "tasks"))).rejects.toMatchObject({ code: "IO" });
    } finally {
      chmodSync(parent, 0o755);
    }
  });

  it("reports a duplicate before canonicalizing a later unusable record", async () => {
    // The merge checks, then normalizes, in that order. Normalizing the whole
    // graph first — which is one way to spread the CPU cost — lets a record the
    // canonicalizer cannot touch raise INTERNAL from a graph whose real defect
    // is a duplicate id, changing the CLI envelope and the HTTP body for the
    // same tree.
    const root = tmp();
    const tasksRoot = join(root, "tasks");
    writeGraph(join(tasksRoot, "a", "tasks.json"), { dup: task() });
    writeGraph(join(tasksRoot, "b", "tasks.json"), { dup: task(), bad: null });

    await expect(loadTaskStore(tasksRoot)).rejects.toMatchObject({
      code: "INVALID",
      message: expect.stringContaining("duplicate task id 'dup'"),
    });
  });

  it("derives every milestone's state from its children, across files", async () => {
    // The loader is the one choke point every reader and writer passes through,
    // so a milestone's recorded state never has to be trusted — and a milestone
    // whose children span bundle files is derived from all of them.
    const root = tmp();
    const tasksRoot = join(root, "tasks");
    writeGraph(join(tasksRoot, "ms", "tasks.json"), {
      ms: task({ title: "ms", state: "ready" }),
      a: task({ parent: "ms", title: "a", state: "done" }),
    });
    writeGraph(join(tasksRoot, "other", "tasks.json"), {
      b: task({ parent: "ms", title: "b", state: "running" }),
    });

    const store = await loadTaskStore(tasksRoot);
    expect(store.tasks.ms!.state).toBe("running");
  });

  it("corrects a recorded milestone state without touching the file it came from", async () => {
    const root = tmp();
    const tasksRoot = join(root, "tasks");
    const file = join(tasksRoot, "ms", "tasks.json");
    writeGraph(file, {
      ms: task({ title: "ms", state: "ready" }),
      a: task({ parent: "ms", title: "a", state: "done" }),
    });
    const before = readFileSync(file, "utf-8");

    const store = await loadTaskStore(tasksRoot);
    expect(store.tasks.ms!.state).toBe("done");
    expect(readFileSync(file, "utf-8")).toBe(before); // reads never write

    saveTaskStore(store); // ...but the next write projects the derived value
    expect(JSON.parse(readFileSync(file, "utf-8")).ms.state).toBe("done");
  });

  it("defaults the edges of a record that has none", async () => {
    const root = tmp();
    writeGraph(join(root, "tasks.json"), { a: { state: "ready", title: "t", acceptCriteria: "ok" } });
    const { tasks } = await loadTaskStore(root);
    expect(tasks["a"]).toMatchObject({ parent: null, depends: [] });
    expect(validateGraph(tasks).ok).toBe(true);
  });

  it("names the file and the id of a record that is not an object", async () => {
    const root = tmp();
    writeGraph(join(root, "tasks.json"), { a: null });
    await expect(loadTaskStore(root)).rejects.toMatchObject({ code: "INVALID", message: expect.stringContaining("task 'a' in ") });
  });

  it("names the task whose depends is not a list", async () => {
    const root = tmp();
    writeGraph(join(root, "tasks.json"), { a: { state: "ready", depends: 5 } });
    await expect(loadTaskStore(root)).rejects.toMatchObject({ code: "INVALID", message: expect.stringContaining("'a'") });
  });

  it("does not block the event loop while it walks", async () => {
    // The whole point of rule 5: an unrelated queued callback must get to run
    // during the walk, which a synchronous recursive readdir never allows.
    const root = tmp();
    const tasksRoot = join(root, "tasks");
    for (let i = 0; i < 60; i++) {
      writeGraph(join(tasksRoot, `t${i}`, "tasks.json"), { [`t${i}`]: task() });
    }

    let ticks = 0;
    const tick = (): void => {
      ticks++;
      if (ticks < 1000) setImmediate(tick);
    };
    setImmediate(tick);
    await loadTaskStore(tasksRoot);
    expect(ticks).toBeGreaterThan(0);
  });
});

describe("saveTaskStore", () => {
  it("keeps a symlink and the mode of its target, whatever the umask", () => {
    const root = tmp();
    const real = join(root, "real.json");
    const link = join(root, "tasks.json");
    writeFileSync(real, "{}\n");
    chmodSync(real, 0o664);
    symlinkSync(real, link);
    const umask = process.umask(0o077);
    try {
      saveTasks(link, { a: { parent: null, depends: [], state: "ready" } });
    } finally {
      process.umask(umask);
    }
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(statSync(real).mode & 0o777).toBe(0o664);
    expect(readFileSync(real, "utf-8")).toContain('"a"');
  });

  it("replaces the changed file and does not touch the others", async () => {
    const root = tmp();
    const file = (id: string): string => join(root, id, "tasks.json");
    for (const id of ["a", "b"]) saveTasks(file(id), { [id]: { parent: null, depends: [], state: "ready", workset: "active" } });
    const inode = (id: string): number => statSync(file(id)).ino;
    const before = { a: inode("a"), b: inode("b") };
    const reader = openSync(file("a"), "r");

    const store = await loadTaskStore(root);
    store.tasks["a"]!.title = "new";
    saveTaskStore(store);

    expect(inode("a")).not.toBe(before.a);
    expect(inode("b")).toBe(before.b);
    // A reader that opened the file before the write still has all of the old one.
    expect(JSON.parse(readFileSync(reader, "utf-8")).a.title).toBeUndefined();
    closeSync(reader);
    expect(readdirSync(join(root, "a"))).toEqual(["tasks.json"]);
  });

  it("writes existing tasks back to their source file and new tasks to their own bundle file", async () => {
    const root = tmp();
    const tasksRoot = join(root, "tasks");
    const source = join(tasksRoot, "cli", "tasks.json");
    writeGraph(source, { x: task({ title: "x" }) });

    const store = await loadTaskStore(tasksRoot);
    store.tasks.x!.title = "updated";
    store.tasks.y = { parent: null, depends: [], state: "ready", workset: "active", title: "y", description: "d", acceptCriteria: "ok" };
    saveTaskStore(store);

    const sourceGraph = JSON.parse(readFileSync(source, "utf-8"));
    const rootGraph = JSON.parse(readFileSync(join(tasksRoot, "y", "tasks.json"), "utf-8"));
    expect(sourceGraph.x.title).toBe("updated");
    expect(rootGraph.y.title).toBe("y");
  });
});

it("writes a new task to the file of its parent, or else to its own", async () => {
  const root = tmp();
  writeGraph(join(root, "cli", "tasks.json"), { x: task() });
  const store = await loadTaskStore(root);
  for (const [id, parent] of [["child", "x"], ["top", null]] as const) {
    store.tasks[id] = { parent, depends: [], state: "ready" };
    sourceForNewTask(store, id, parent);
  }
  saveTaskStore(store);
  expect(Object.keys(await loadTasks(join(root, "cli", "tasks.json")))).toEqual(["x", "child"]);
  expect(Object.keys(await loadTasks(join(root, "top", "tasks.json")))).toEqual(["top"]);
});

describe("loadTaskStore agents normalization", () => {
  async function storeWith(over: Record<string, unknown>) {
    const root = tmp();
    const file = join(root, "tasks", "tasks.json");
    writeGraph(file, { t: { parent: null, depends: [], state: "ready", ...over } });
    return { store: await loadTaskStore(join(root, "tasks")), file };
  }

  it("upgrades a legacy agent string to an agents list", async () => {
    const { store } = await storeWith({ agent: "claude" });
    expect(store.tasks.t!.agents).toEqual(["claude"]);
    expect("agent" in store.tasks.t!).toBe(false);
  });

  it("trims, drops empty handles, and dedupes the agents list", async () => {
    const { store } = await storeWith({ agents: [" claude ", "claude", "", "codex"] });
    expect(store.tasks.t!.agents).toEqual(["claude", "codex"]);
  });

  it("prefers agents over a stale legacy agent when both appear", async () => {
    const { store } = await storeWith({ agent: "old", agents: ["claude"] });
    expect(store.tasks.t!.agents).toEqual(["claude"]);
  });

  it("honors an explicit empty agents array over a stale legacy agent", async () => {
    const { store } = await storeWith({ agent: "old", agents: [] });
    expect("agents" in store.tasks.t!).toBe(false);
    expect("agent" in store.tasks.t!).toBe(false);
  });

  it("drops an empty or whitespace-only legacy agent entirely", async () => {
    const { store } = await storeWith({ agent: "  " });
    expect("agents" in store.tasks.t!).toBe(false);
    expect("agent" in store.tasks.t!).toBe(false);
  });

  it("omits agent and writes only agents back to disk", async () => {
    const { store, file } = await storeWith({ agent: "claude" });
    store.tasks["t"]!.title = "changed";
    saveTaskStore(store);
    const body = readFileSync(file, "utf-8");
    expect(body).toContain('"agents"');
    expect(body).not.toContain('"agent"');
  });
});

describe("saveTaskStore and a file that something else writes", () => {
  it("leaves a file without a change of its own that had older tasks during the read", async () => {
    const dir = tmp();
    const [one, other] = [join(dir, "o", "tasks.json"), join(dir, "m1", "tasks.json")];
    writeGraph(one, { o: task() });
    writeGraph(other, { m1: task({ title: "older" }) });
    const store = await loadTaskStore(dir);
    const restored = JSON.stringify({ m1: task({ title: "of git" }) });
    writeFileSync(other, restored);

    store.tasks["o"]!.depends.push("m1");
    saveTaskStore(store);

    expect(readFileSync(other, "utf-8")).toBe(restored);
    expect(JSON.parse(readFileSync(one, "utf-8")).o.depends).toEqual(["m1"]);
  });
});
