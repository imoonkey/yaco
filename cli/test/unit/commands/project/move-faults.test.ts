/** `project move` when something is in its way: no log, trust or memory may get lost. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { handleProject } from "../../../../src/commands/project/index.ts";
import { encodeClaudeCwd } from "../../../../src/lib/core/project/encode.ts";

const ENV = { ...process.env };
let root: string;
let from: string;
let to: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "yaco-move-faults-")));
  [from, to] = [join(root, "src", "alpha"), join(root, "dst", "beta")];
  mkdirSync(to, { recursive: true });
  delete process.env["YACO_AGENT_SESSIONS_DIR"];
  Object.assign(process.env, { HOME: root, YACO_HOME: join(root, ".yaco") });
  put(".yaco/projects.json", JSON.stringify([{ id: "alpha", path: from }]));
});
afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...ENV };
  rmSync(root, { recursive: true, force: true });
});

const at = (path: string) => join(root, path);
const read = (path: string) => readFileSync(at(path), "utf-8");
function put(path: string, text: string): void {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text);
}
const record = (cwd: string) => `${JSON.stringify({ type: "user", cwd, timestamp: "2026-01-01T00:00:00.000Z" })}\n`;
const claude = (cwd: string) => `.claude/projects/${encodeClaudeCwd(cwd)}`;
const move = (...args: string[]) => handleProject(["move", ...(args.length > 0 ? args : [from, to])], { json: true });

describe("the logs of Claude", () => {
  it("a second run completes a move that stopped in the middle", async () => {
    for (const id of ["a", "b", "c"]) put(`${claude(from)}/${id}.jsonl`, record(from));
    const obstacle = `${claude(from)}/b.jsonl.${process.pid}.tmp`;
    symlinkSync("/no-such-folder/x", at(obstacle)); // The write fails, as on a full disk.
    await expect(move()).rejects.toMatchObject({ code: "IO", message: expect.stringMatching(/b\.jsonl.*again/s) });

    await move();
    for (const id of ["a", "b", "c"]) expect(read(`${claude(to)}/${id}.jsonl`)).toBe(record(to));
    expect(existsSync(at(claude(from)))).toBe(false);
    await expect(move()).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("the memory and the folders of the sessions come along into a folder that is there", async () => {
    const warning = vi.spyOn(console, "error").mockImplementation(() => {});
    put(`${claude(from)}/a.jsonl`, record(from));
    put(`${claude(from)}/a/subagents/one.jsonl`, record(from));
    put(`${claude(from)}/memory/fact.md`, "fact");
    put(`${claude(from)}/memory/MEMORY.md`, "old index");
    put(`${claude(to)}/memory/MEMORY.md`, "new index");
    put(`${claude(to)}/z.jsonl`, record(to));

    await move();

    expect(read(`${claude(to)}/a/subagents/one.jsonl`)).toBe(record(from));
    expect(read(`${claude(to)}/memory/fact.md`)).toBe("fact");
    expect([read(`${claude(to)}/memory/MEMORY.md`), read(`${claude(from)}/memory/MEMORY.md`)]).toEqual(["new index", "old index"]);
    expect(warning.mock.calls.flat().join()).toContain(at(`${claude(from)}/memory/MEMORY.md`));
  });

  it("a second run finds a memory that could not move", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    put(`${claude(from)}/a.jsonl`, record(from));
    put(`${claude(from)}/memory/fact.md`, "fact");
    mkdirSync(at(`${claude(to)}/memory`), { recursive: true });
    chmodSync(at(`${claude(to)}/memory`), 0o555);
    await expect(move()).rejects.toMatchObject({ code: "IO", message: expect.stringContaining("again") });
    chmodSync(at(`${claude(to)}/memory`), 0o755);
    await move();
    expect([read(`${claude(to)}/memory/fact.md`), read(`${claude(to)}/a.jsonl`)]).toEqual(["fact", record(to)]);
  });

  it("a new name that Claude writes in the same way", async () => {
    const [snake, kebab] = [at("my_app"), at("my-app")];
    mkdirSync(kebab);
    put(`${claude(snake)}/a.jsonl`, record(snake));
    await move(snake, kebab);
    expect(read(`${claude(kebab)}/a.jsonl`)).toBe(record(kebab));
    await expect(move(snake, kebab)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("Codex", () => {
  it("does not write a table of config.toml twice", async () => {
    put(".codex/config.toml", `model = "x"\n\n[projects."${from}"]\ntrust_level = "untrusted"\n\n[projects."${to}"]\ntrust_level = "trusted"\n\n[tui]\nx = 1\n`);
    await move();
    expect(read(".codex/config.toml")).toBe(`model = "x"\n\n[projects."${to}"]\ntrust_level = "trusted"\n\n[tui]\nx = 1\n`);
  });

  it("keeps what follows the table that it removes", async () => {
    const rest = `# note on tui\n  [tui]\nx = 1\n[projects."${to}"]\ntrust_level = "trusted"\n`;
    put(".codex/config.toml", `[projects."${from}"]\ntrust_level = "untrusted"\n\n${rest}`);
    await move();
    expect(read(".codex/config.toml")).toBe(rest);
  });

  it("refuses while a live session writes to a log of the plan", async () => {
    const log = ".codex/sessions/2026/01/01/rollout-2026-01-01T00-00-00-thread-1.jsonl";
    const text = `${JSON.stringify({ type: "session_meta", payload: { cwd: from } })}\n`;
    put(log, text);
    const state = { handle: "w", provider: "codex", sessionPath: from, pid: process.pid, sessionId: "thread-1", status: "idle", createdAt: "2026-01-01T00:00:00.000Z" };
    put(".yaco/sessions/w.json", JSON.stringify(state));

    await expect(move()).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("yaco agent kill w") });
    expect(read(log)).toBe(text);
    await move(from, to, "--dry-run");

    put(".yaco/sessions/w.json", JSON.stringify({ ...state, status: "crashed" }));
    await move();
    expect(read(log)).toContain(to);
  });
});

describe("the paths and the list of projects", () => {
  it("takes both paths through a symlink", async () => {
    symlinkSync(root, at("link"));
    put(`${claude(from)}/a.jsonl`, record(from));
    await move(at("link/src/alpha"), at("link/dst/beta"));
    expect(JSON.parse(read(".yaco/projects.json"))).toEqual([{ id: "alpha", path: to }]);
    expect(read(`${claude(to)}/a.jsonl`)).toBe(record(to));
  });

  it("--force takes an old path that is a link to the new one", async () => {
    mkdirSync(dirname(from), { recursive: true });
    symlinkSync(to, from);
    put(`${claude(from)}/a.jsonl`, record(from));
    await move(from, to, "--force");
    expect(JSON.parse(read(".yaco/projects.json"))).toEqual([{ id: "alpha", path: to }]);
  });

  it("changes nothing when projects.json is damaged", async () => {
    put(".yaco/projects.json", "[{");
    put(`${claude(from)}/a.jsonl`, record(from));
    await expect(move()).rejects.toMatchObject({ code: "ENV", message: expect.stringContaining("projects.json") });
    expect(read(`${claude(from)}/a.jsonl`)).toBe(record(from));
  });
});
