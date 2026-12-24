/** `yaco uninstall` after a real `yaco install`, in a HOME of the test. */
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runInstall } from "../../../src/commands/install.ts";
import { handleUninstall, runUninstall } from "../../../src/commands/uninstall.ts";

const ORIG = { HOME: process.env["HOME"], YACO_HOME: process.env["YACO_HOME"] };
let sandbox: string;
let home: string;
let yacoHome: string;

beforeEach(() => {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), "yaco-uninstall-")));
  home = process.env["HOME"] = join(sandbox, "home");
  yacoHome = process.env["YACO_HOME"] = join(home, ".yaco");
  mkdirSync(home);
});

afterEach(() => {
  for (const [name, value] of Object.entries(ORIG)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(sandbox, { recursive: true, force: true });
});

const install = () => runInstall({
  cliOnly: true, skipHooks: false, noRegistry: true, skipLinks: false, skipDoctor: true, dryRun: false, force: false, json: true, repoRoot: sandbox,
});

/** Each path of the home with its content, without the state of yaco. */
function snapshot(dir = home, prefix = ""): Record<string, string> {
  return Object.assign({}, ...readdirSync(dir).filter((name) => join(dir, name) !== yacoHome).map((name) => {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return { [prefix + name]: `-> ${readlinkSync(path)}` };
    if (stat.isDirectory()) return { [`${prefix}${name}/`]: "", ...snapshot(path, `${prefix}${name}/`) };
    return { [prefix + name]: readFileSync(path, "utf-8") };
  }));
}

function write(path: string, body: unknown): void {
  mkdirSync(join(home, path, ".."), { recursive: true });
  writeFileSync(join(home, path), typeof body === "string" ? body : JSON.stringify(body, null, 2) + "\n");
}

it("gives a home back as it was before the install", async () => {
  const mine = { type: "command", command: "say done" };
  write(".claude/settings.json", { model: "opus", hooks: { Stop: [{ hooks: [mine] }], CwdChanged: [] } });
  write(".codex/hooks.json", { hooks: { Stop: [{ hooks: [mine] }] } });
  write(".codex/config.toml", 'model = "x"\n');
  write(".claude/skills/mine/SKILL.md", "my skill");
  mkdirSync(join(home, "dotfiles", "other"), { recursive: true });
  symlinkSync(join(home, "dotfiles", "other"), join(home, ".claude", "skills", "other"));
  const before = snapshot();
  await install();
  symlinkSync(readlinkSync(join(home, ".claude", "skills", "tdd")), join(home, ".claude", "skills", "my-tdd"));

  const { kept } = runUninstall({ yes: true, state: false });

  const after = snapshot();
  expect(after[".claude/skills/my-tdd"]).toMatch(/tdd$/);
  expect(after[".agents/skills"]).toBe(`-> ${join(home, ".claude", "skills")}`);
  expect(kept).toEqual([expect.stringContaining(".agents/skills"), expect.stringContaining(".yaco")]);
  for (const added of [".claude/skills/my-tdd", ".agents/skills", ".agents/"]) delete after[added];
  expect(after).toEqual(before);
  expect(existsSync(join(yacoHome, "agent-wrapper.sh"))).toBe(true);
  expect(runUninstall({ yes: true, state: false }).removed).toEqual([]);
});

it("leaves no hook, link or setting in a home that had none, and a hook that the user put beside one of yaco", async () => {
  await install();
  const path = join(home, ".claude", "settings.json");
  const settings = JSON.parse(readFileSync(path, "utf-8"));
  settings.hooks.Stop[0].hooks.push({ type: "command", command: "say done" });
  writeFileSync(path, JSON.stringify(settings));

  runUninstall({ yes: true, state: false });

  expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual({ hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } });
  expect(Object.keys(snapshot()).sort()).toEqual([".agents/", ".claude/", ".claude/settings.json", ".codex/", ".codex/hooks.json"]);
});

it("changes nothing without --yes, and lists the same as with it", async () => {
  await install();
  const before = snapshot();
  const plan = runUninstall({ yes: false, state: true });
  expect(plan.removed.at(-1)).toContain("agent-wrapper.sh");
  expect(snapshot()).toEqual(before);
  expect(handleUninstall([], { json: false })).toMatchObject({ value: { text: expect.stringContaining("Run it again with --yes") } });
  expect(runUninstall({ yes: true, state: true }).removed).toEqual(plan.removed);
  expect(existsSync(yacoHome)).toBe(false);
});

it("removes the links of an npm package that is gone, and not those of another checkout", async () => {
  const skills = join(home, ".claude", "skills");
  mkdirSync(skills, { recursive: true });
  symlinkSync("/gone/lib/node_modules/yaco-cli/agent-config/global/skills/tdd", join(skills, "tdd"));
  symlinkSync("/gone/dotfiles/agent-config/global/skills/qa", join(skills, "qa"));
  writeFileSync(join(skills, ".DS_Store"), "");
  expect(runUninstall({ yes: true, state: false }).kept).toEqual([expect.stringContaining("skills/qa")]);
  expect(readdirSync(skills).sort()).toEqual([".DS_Store", "qa"]);
});

it("changes nothing when it cannot do all of it", async () => {
  await install();
  write(".codex/hooks.json", "{ not json");
  const before = snapshot();
  expect(() => runUninstall({ yes: true, state: false })).toThrow(/hooks\.json is not a valid hook config/);
  expect(snapshot()).toEqual(before);
});

it("--state deletes only ~/.yaco, and a second run has nothing to do", async () => {
  await install();
  runUninstall({ yes: true, state: true });
  expect(runUninstall({ yes: true, state: true })).toEqual({ dryRun: false, removed: [], kept: [] });

  const other = process.env["YACO_HOME"] = join(home, "Documents");
  await install();
  expect(runUninstall({ yes: true, state: true }).kept).toEqual([expect.stringContaining("delete it yourself")]);
  process.env["YACO_HOME"] = `${yacoHome}/`;
  symlinkSync(other, yacoHome);
  expect(runUninstall({ yes: true, state: true }).kept).toEqual([expect.stringContaining("it is a link")]);
  expect(existsSync(join(other, "agent-wrapper.sh"))).toBe(true);
});

it("goes on after a step that fails, and names it", async () => {
  await install();
  const skills = join(home, ".claude", "skills");
  chmodSync(skills, 0o555);
  try {
    expect(() => runUninstall({ yes: true, state: true })).toThrow(/removed the yaco hooks in .*settings\.json[^]*removed the state folder[^]*failed: the link .*tdd/);
  } finally {
    chmodSync(skills, 0o755);
  }
  runUninstall({ yes: true, state: true });
  expect(existsSync(skills)).toBe(false);
});

it("writes through a linked config.toml", async () => {
  write("dot/config.toml", "");
  mkdirSync(join(home, ".codex"));
  symlinkSync(join(home, "dot", "config.toml"), join(home, ".codex", "config.toml"));
  await install();
  runUninstall({ yes: true, state: false });
  expect(snapshot()).toMatchObject({ "dot/config.toml": "", ".codex/config.toml": `-> ${join(home, "dot", "config.toml")}` });
});

it("removes the one link of an old install to the skills of a checkout", () => {
  write("yaco/cli/package.json", { name: "yaco-cli" });
  mkdirSync(join(home, "yaco", "agent-config", "global", "skills", "tdd"), { recursive: true });
  mkdirSync(join(home, ".claude"));
  symlinkSync(join(home, "yaco", "agent-config", "global", "skills"), join(home, ".claude", "skills"));
  runUninstall({ yes: true, state: false });
  expect(readdirSync(join(home, ".claude"))).toEqual([]);
  expect(existsSync(join(home, "yaco", "agent-config", "global", "skills", "tdd"))).toBe(true);
});

it("keeps two links of the user to one folder", () => {
  for (const dir of ["dot/skills", ".claude", ".agents"]) mkdirSync(join(home, dir), { recursive: true });
  for (const dir of [".claude", ".agents"]) symlinkSync(join(home, "dot", "skills"), join(home, dir, "skills"));
  expect(runUninstall({ yes: true, state: false }).removed).toEqual([]);
});

it("rejects an unknown argument", () => {
  expect(() => handleUninstall(["--dryrun"], { json: false })).toThrow(/unknown uninstall argument: --dryrun/);
});
