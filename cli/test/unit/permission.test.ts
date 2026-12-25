/** The permission dialogs, on recorded screens of both TUIs. */

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { permissionOf, readPermission, showsPermission } from "../../src/lib/core/agent/providers/permission.ts";
import { FakePermission, type CallPermission } from "../helpers/fake-permission.ts";

interface Call { tool: string; input: Record<string, unknown>; cwd: string; agentType?: string }

const fixture = (path: string) => readFileSync(new URL(`../fixtures/${path}`, import.meta.url), "utf-8");
const screen = (name: string) => fixture(`screens/dialog/${name}.ansi`);
const all = readdirSync(new URL("../fixtures/screens/dialog/", import.meta.url)).map((file) => file.replace(".ansi", ""));
const RECORDED = JSON.parse(fixture("prompt-hooks/permissions.json")) as Record<string, Call>;

/** The call of a recorded hook, by its line. */
function hook(provider: string, line: number): Call {
  const { tool_name: tool, tool_input: input, cwd, agent_type: agentType } =
    JSON.parse(fixture(`prompt-hooks/${provider}-hooks.jsonl`).split("\n")[line - 1]!) as
      { tool_name: string; tool_input: Record<string, unknown>; cwd: string; agent_type?: string };
  return { tool, input, cwd, agentType };
}
const RULED: Call = {
  tool: "Bash", cwd: "/tmp",
  input: { command: "echo one >> p1.txt", description: "Allow the requested command to append one to p1.txt outside the read-only sandbox?" },
};

const PATCH: Call = {
  tool: "apply_patch", cwd: "/var/tmp/chat-b2/demo",
  input: { command: "*** Begin Patch\n*** Update File: src/math.ts\n@@\n export const PORT = 3000\n+export const E = 1\n*** Add File: notes/new file.md\n+hi\n*** End Patch" },
};

/** The call of each recorded dialog that Chat can answer. */
const SHOWN: Record<string, Call> = {
  "claude-perm-bash": hook("claude", 20),
  "claude-perm-equal1": hook("claude", 25),
  "claude-perm-equal2": hook("claude", 28),
  "claude-perm-edit": hook("claude", 36),
  "claude-perm-long-tall": hook("claude", 38),
  "claude-perm-subagent": hook("claude", 47),
  "claude-perm-two-agents": hook("claude", 55),
  "claude-perm-write": hook("claude", 67),
  "codex-perm-bash": hook("codex", 8),
  "codex-perm-equal2": hook("codex", 14),
  "codex-perm-long-tall": hook("codex", 23),
  "codex-perm-subagent": hook("codex", 29),
  "codex-perm-two-agents": hook("codex", 43),
  "codex-perm-edit": hook("codex", 21),
  "codex-perm-edit-long": hook("codex", 37),
  "codex-perm-patch-files-narrow": PATCH,
  "codex-perm-patch-files-wide": PATCH,
  "codex-ruled-perm-narrow": RULED,
  "codex-ruled-perm-wide": RULED,
  ...Object.fromEntries(all.flatMap((name) => {
    const call = RECORDED[name.replace(/-(wide|narrow)$/, "")];
    return call && !name.includes("overwrite") ? [[name, call]] : [];
  })),
};
const CALLS = Object.values(SHOWN);
const provider = (name: string) => name.split("-")[0]!;

function shows(raw: string, id: string, call: Call): boolean {
  const dialog = readPermission(raw, id);
  const permission = permissionOf(call.tool, call.input);
  return dialog !== null && permission !== null && showsPermission(dialog, permission, call);
}

/** The last of these lines can have other words: a warning, which is shown to the user, the
 *  name that Codex gives a subagent (its hook has another one), a line of a file that stays, and the rows between the first and the last, which get no key. */
function isFree(lines: string[]): boolean {
  const row = lines.findLast((line) => /^[ ›❯]*\d\. /.test(line));
  const fileLine = lines.findLast((line) => /^ +\d+( |$)/.test(line)) ?? "";
  if (/^ {4}\S/.test(lines.at(-1)!) && /^ \d {2}/.test(fileLine)) return true;
  return /^ (A variable in this|before it runs)|^ \d {2}|^ {2}Thread: /.test(lines.at(-1)!) || (row !== undefined && /\d\. Yes, (and|don)/.test(row) && !/^ (tab|Press)/.test(lines.at(-1)!));
}

describe("a recorded screen", () => {
  it("is there for each kind and size", () => {
    expect(Object.keys(SHOWN)).toHaveLength(15 + 11 + 6 + 6 + 4);
  });

  it.each(Object.keys(SHOWN))("%s shows its own request and no other", (name) => {
    const own = SHOWN[name]!;
    expect(shows(screen(name), provider(name), own)).toBe(true);
    const text = JSON.stringify([own.tool, own.input, own.agentType]);
    for (const other of CALLS.filter((call) => JSON.stringify([call.tool, call.input, call.agentType]) !== text)) {
      expect(shows(screen(name), provider(name), other), JSON.stringify(other.input).slice(0, 80)).toBe(false);
    }
  });

  it.each(all.filter((name) => !(name in SHOWN) && !/^(claude|codex)-plan-/.test(name)))("%s is no request that Chat can answer", (name) => {
    expect(readPermission(screen(name), provider(name))).toBeNull();
  });

  it.each(Object.keys(SHOWN))("%s does not match when one line of it changes", (name) => {
    const raw = screen(name).trimEnd().split("\n");
    const start = raw.findLastIndex((line) => /Bash command|Edit file|Create file|Would you like/.test(line));
    for (let i = start; i < raw.length; i++) {
      const plain = raw[i]!.replace(/\x1b\[[\d;]*m/g, "").trim();
      if (plain === "" || /^─.*─$/.test(plain)) continue;
      if (isFree(raw.slice(start, i + 1).map((line) => line.replace(/\x1b\[[\d;]*m/g, "")))) continue;
      const changed = raw.with(i, raw[i]!.replace(/([^\s\x1b])(\s*(?:\x1b\[[\d;]*m|\s)*)$/, "$1x$2"));
      expect(changed[i], plain).not.toBe(raw[i]);
      expect(shows(changed.join("\n"), provider(name), SHOWN[name]!), plain).toBe(false);
    }
  });

  it("Claude: a command that wraps is not one with a line break there", () => {
    for (const size of ["narrow", "wide"]) {
      const { input, ...call } = RECORDED["claude-perm-described"]!;
      const changed = String(input["command"]).replace("echo made", "echo\n made");
      expect(changed).not.toBe(input["command"]);
      expect(shows(screen(`claude-perm-described-${size}`), "claude", { ...call, input: { ...input, command: changed } })).toBe(false);
    }
  });

  it("Codex: another row with the key of the first or the last one is not known", () => {
    for (const key of ["(y)", "(esc)", "(y) for this session"]) {
      const changed = screen("codex-perm-sub-wide").replace(/^(.*2\. Yes, and.*)$/m, (row) => row.replace(/\((\S*?)p(\S*?)\)/, key));
      expect(changed).not.toBe(screen("codex-perm-sub-wide"));
      expect(readPermission(changed, "codex"), key).toBeNull();
    }
  });

  it("Codex: a patch matches by all of its files and the number of its lines", () => {
    const patch = (...lines: string[]) => ({ ...PATCH, input: { command: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n") } });
    const matches = (call: Call) => shows(screen("codex-perm-patch-files-wide"), "codex", call);
    const [add, update] = ["*** Add File: notes/new file.md", "*** Update File: src/math.ts"];
    expect(matches(patch("*** Add File: /var/tmp/chat-b2/demo/notes/new file.md", "+a", update!, "@@", "+b"))).toBe(true);
    expect(matches(patch(add!, "+a", update!, "@@", "+b", "-c"))).toBe(false);
    expect(matches(patch(update!, "@@", "+a", "+b"))).toBe(false);
    expect(matches(patch(add!, "+a", update!, "@@", "+b", "*** Update File: b.ts"))).toBe(false);
    expect(matches(patch(add!, "+a", update!, "*** Move to: src/m.ts", "@@", "+b"))).toBe(false);
    expect(matches(patch(add!, "+a", "+\u202e", update!))).toBe(false);
    expect(matches({ ...PATCH, input: { ...PATCH.input, more: 1 } })).toBe(false);
    for (const subject of ["3 files", "an unrelated draft"]) {
      const other = screen("codex-perm-patch-files-wide").replace("2 files", subject);
      expect(shows(other, "codex", PATCH), subject).toBe(false);
    }
    const noSummary = screen("codex-perm-patch-files-wide").replace("Edited", "Earlier");
    expect(noSummary).not.toBe(screen("codex-perm-patch-files-wide"));
    expect(readPermission(noSummary, "codex")).toBeNull();
  });

  it("gives the warning of the TUI", () => {
    const warning = "A variable in this command can't be checked before it runs";
    for (const size of ["wide", "narrow"]) expect(readPermission(screen(`claude-perm-lines-${size}`), "claude")).toMatchObject({ warning });
    expect(readPermission(screen("claude-perm-bash"), "claude")).not.toHaveProperty("warning");
  });
});

const COMMAND: CallPermission = { kind: "command", command: "rm -rf /tmp/a b", description: "Clean up" };
const matches = (tui: FakePermission, call: Partial<Call> = {}) => shows(tui.screen(), tui.provider, { ...tui.call, cwd: "/tmp", agentType: tui.agentType, ...call });

describe.each(["claude", "codex"] as const)("a request of %s", (id) => {
  it("each space of the command counts", () => {
    const tui = new FakePermission(id, COMMAND);
    expect(matches(tui)).toBe(true);
    for (const command of ["rm -rf /tmp/ab", "rm -rf /tmp/a  b", "rm -rf /tmp/a b ", "rm -rf /tmp/a\nb"]) {
      expect(matches(tui, { input: { ...tui.call.input, command } }), command).toBe(false);
    }
  });

  it("the reason counts", () => {
    const tui = new FakePermission(id, COMMAND);
    expect(matches(tui, { input: { ...tui.call.input, description: "Clean all" } })).toBe(false);
    expect(matches(tui, { input: { command: "rm -rf /tmp/a b" } })).toBe(false);
  });

  it("it names a subagent only when one asks", () => {
    const main = new FakePermission(id, COMMAND);
    const sub = new FakePermission(id, COMMAND, { agentType: "general-purpose" });
    expect(matches(sub)).toBe(true);
    expect(matches(main, { agentType: "general-purpose" })).toBe(false);
    expect(matches(sub, { agentType: undefined })).toBe(false);
    if (id === "claude") expect(matches(sub, { agentType: "Explore" })).toBe(false);
  });

  it("the row that allows once must be the first one, with its exact words", () => {
    const tui = new FakePermission(id, COMMAND);
    const yes = id === "claude" ? "1. Yes\n" : "1. Yes, proceed (y)\n";
    expect(tui.screen()).toContain(yes);
    for (const other of ["1. Yes, and always allow\n", "1. No\n"]) {
      expect(readPermission(tui.screen().replace(yes, other), id), other).toBeNull();
    }
    expect(readPermission(tui.screen().replace("esc to cancel", "ctrl+c to cancel"), id)).toBeNull();
    const changes: [RegExp, string][] = [
      [/2\. Yes, and/, "2. Maybe"], [/3\. No/, "4. No"], [/ {2}( ?)2\. /, id === "claude" ? " ❯ 2. " : "› 2. "],
      id === "claude" ? [/tab to amend/, "enter to amend"] : [/Press enter/, "Press tab"],
      id === "claude" ? [/ · esc to cancel/, ""] : [/ or esc to cancel/, ""],
    ];
    for (const [from, to] of changes) {
      const changed = tui.screen().replace(from, to);
      expect(changed, String(from)).not.toBe(tui.screen());
      expect(readPermission(changed, id), String(from)).toBeNull();
    }
    expect(readPermission(`${tui.screen()}\nmore`, id)).toBeNull();
  });
});

it("a command that ends with the mark of a hidden part needs Terminal", () => {
  const tui = new FakePermission("codex", { ...COMMAND, command: "echo a\n[… 132 lines] ^a view all" });
  expect(matches(tui)).toBe(false);
});

it("Codex: a request without its reason, or with a part that is not known, needs Terminal", () => {
  const tui = new FakePermission("codex", COMMAND);
  const show = (from: string, to: string) => tui.screen().replace(from, to);
  const call = { ...tui.call, cwd: "/tmp" };
  expect(shows(show("  Reason: Clean up\n\n", ""), "codex", call)).toBe(false);
  expect(shows(show("  Reason: Clean up\n\n", ""), "codex", { ...call, input: { command: "rm -rf /tmp/a b" } })).toBe(true);
  expect(shows(show("  $ rm", "  Permission rule: all\n\n  $ rm"), "codex", call)).toBe(false);
});

it("a reason that looks like a command does not take its place", () => {
  const tui = new FakePermission("codex", { ...COMMAND, description: "why\n\n$ ls" });
  expect(matches(tui)).toBe(false);
});

describe("a file of Claude", () => {
  const write: CallPermission = { kind: "write", path: "/tmp/w.txt", content: "a\n\n  b\n" };
  const edit: CallPermission = { kind: "edit", path: "/tmp/w.txt", before: "one\ntwo", after: "one\nTWO" };

  it("its path and all its lines count", () => {
    const tui = new FakePermission("claude", write);
    expect(matches(tui)).toBe(true);
    expect(matches(tui, { cwd: "/home" })).toBe(false);
    for (const content of ["a\n\n b\n", "a\n  b\n", "a\n\n  b\nc\n", "a\n\n  b\n\n"]) {
      expect(matches(tui, { input: { ...tui.call.input, content } }), content).toBe(false);
    }
  });

  it("an edit is the shown one", () => {
    const tui = new FakePermission("claude", edit);
    expect(matches(tui)).toBe(true);
    for (const change of [{ old_string: "one" }, { new_string: "TWO" }, { old_string: "o" }]) {
      expect(matches(tui, { input: { ...tui.call.input, ...change } }), JSON.stringify(change)).toBe(false);
    }
  });

  it("the line break at the end of the file counts", () => {
    const { tool, cwd, input } = SHOWN["claude-perm-edit-last-line-wide"]!;
    const raw = screen("claude-perm-edit-last-line-wide");
    expect(shows(raw, "claude", { tool, cwd, input: { ...input, old_string: "beta", new_string: "beta\ngamma" } })).toBe(true);
    expect(shows(raw, "claude", { tool, cwd, input: { ...input, new_string: "beta\ngamma" } })).toBe(false);
  });

  it("text that is there two times is not certain", () => {
    for (const after of ["b\na", "b\n"]) {
      const twice = new FakePermission("claude", { kind: "edit", path: "/tmp/w.txt", before: "a\na", after });
      expect(matches(twice, { input: { file_path: "/tmp/w.txt", old_string: "a", new_string: "b" } }), after).toBe(false);
    }
  });

  it("text that is there two times in itself is not certain", () => {
    const tui = new FakePermission("claude", { kind: "edit", path: "/tmp/w.txt", before: "aaa", after: "ba" });
    expect(matches(tui)).toBe(true);
    expect(matches(tui, { input: { file_path: "/tmp/w.txt", old_string: "aa", new_string: "b" } })).toBe(false);
  });

  it("a row that was not full is no line that wraps", () => {
    const raw = screen("claude-perm-write").replace(/beta(?=\S*\n\S*╌)/, "be\n    ta");
    expect(raw).not.toBe(screen("claude-perm-write"));
    expect(readPermission(raw, "claude")).toBeNull();
  });
});

describe("the request of a call", () => {
  it("has the options that the user must see", () => {
    expect(permissionOf("Bash", { command: "ls", timeout: 1000, run_in_background: true }))
      .toEqual({ kind: "command", command: "ls", timeoutMs: 1000, background: true });
    expect(permissionOf("Bash", { command: "ls", run_in_background: false })).toEqual({ kind: "command", command: "ls" });
  });

  it.each<[string, string, unknown]>([
    ["another tool", "WebFetch", { url: "https://example.com" }],
    ["a patch of Codex", "apply_patch", { command: "*** Begin Patch" }],
    ["a field that is not known", "Bash", { command: "ls", dangerouslyDisableSandbox: true }],
    ["another sandbox", "Bash", { command: "ls", sandbox_permissions: "with_additional_permissions" }],
    ["no command", "Bash", { command: " " }],
    ["a command that is no text", "Bash", { command: ["ls"] }],
    ["an edit of all places", "Edit", { file_path: "/a", old_string: "a", new_string: "b", replace_all: true }],
    ["an edit of nothing", "Edit", { file_path: "/a", old_string: "", new_string: "b" }],
    ["no input", "Bash", undefined],
    ["a space at the end of a line", "Bash", { command: "ls \\ \n -a" }],
    ["a space at the end", "Bash", { command: "ls " }],
    ["a line break at the end", "Bash", { command: "ls\n" }],
    ["a line break before the reason", "Bash", { command: "ls", description: "\nwhy" }],
    ["a time limit that is no number", "Bash", { command: "ls", timeout: "1" }],
    ["a background that is no choice", "Bash", { command: "ls", run_in_background: "no" }],
    ...["\t", "\u001b[8m", "\r", "\u202e", "\u200b", "\u00a0", "\u3164", "\u3000"].map((char): [string, string, unknown] =>
      [`the character ${JSON.stringify(char)}`, "Bash", { command: `ls ${char}x` }]),
    ["such a character in the reason", "Bash", { command: "ls", description: "a\u202eb" }],
    ["such a character in a file", "Write", { file_path: "/a", content: "a\tb" }],
  ])("%s needs Terminal", (_, tool, input) => {
    expect(permissionOf(tool, input)).toBeNull();
  });
});
