/** The composer catalog over provider homes made for the test. */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readComposer, readFrontMatter } from "../../src/lib/core/agent/providers/composer.ts";
import { listProviderIds } from "../../src/lib/core/agent/providers/index.ts";

let root: string;
let home: string;
let repo: string;
let previousHome: string | undefined;

beforeEach(() => {
  previousHome = process.env.HOME;
  root = realpathSync(mkdtempSync(join(tmpdir(), "yaco-composer-")));
  home = join(root, "home");
  repo = join(root, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(home);
  process.env.HOME = home;
});
afterEach(() => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  rmSync(root, { recursive: true, force: true });
});

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
const skill = (dir: string, front: string) => write(join(dir, "SKILL.md"), `---\n${front}\n---\nBody\n`);
const names = async (provider: string, cwd = repo) => (await readComposer(provider, cwd))!.skills.map((s) => s.name);

it("knows every registered provider, and no other", async () => {
  for (const id of listProviderIds()) expect(await readComposer(id, repo)).not.toBeNull();
  expect(await readComposer("shell", repo)).toBeNull();
});

it("gives the tokens of each provider", async () => {
  expect(await readComposer("claude", repo)).toMatchObject({ skillPrefix: "/", filePrefix: "@", skills: [] });
  expect(await readComposer("codex", repo)).toMatchObject({ skillPrefix: "$", filePrefix: "", skills: [] });
});

describe("claude", () => {
  it("reads user, project and nested commands, named by their folder", async () => {
    skill(join(home, ".claude/skills/review"), "name: Other name\ndescription: From the user");
    skill(join(repo, ".claude/skills/review"), "description: From the project");
    skill(join(repo, ".claude/skills/deploy"), "description: Ship it");
    skill(join(repo, ".claude/skills/group/deep"), "description: Too deep");
    write(join(repo, ".claude/commands/db/migrate.md"), "Migrate");
    skill(join(repo, "app/.claude/skills/ui"), "description: UI only");
    skill(join(repo, ".agents/skills/shared"), "description: Not for Claude");
    expect((await readComposer("claude", join(repo, "app")))!.skills).toEqual([
      { name: "db:migrate", description: "" },
      { name: "deploy", description: "Ship it" },
      { name: "review", description: "From the user" },
      { name: "ui", description: "UI only" },
    ]);
    expect(await names("claude")).toEqual(["db:migrate", "deploy", "review"]);
  });

  it("leaves out what is off, not for the user, or named as a command", async () => {
    for (const name of ["on", "off", "gone", "compact"]) skill(join(home, ".claude/skills", name), "description: x");
    skill(join(home, ".claude/skills/model-only"), "user-invocable: false");
    write(join(home, ".claude/settings.json"), JSON.stringify({ skillOverrides: { off: "off", on: "off" } }));
    write(join(repo, ".claude/settings.json"), JSON.stringify({ skillOverrides: { on: "on" } }));
    write(join(repo, ".claude/settings.local.json"), JSON.stringify({ skillOverrides: { gone: "off" } }));
    expect(await names("claude")).toEqual(["on"]);
  });

  it("reads the plugins that are enabled, for this project", async () => {
    const plugin = (id: string, extra = {}) => {
      const installPath = join(home, ".claude/plugins/cache", id);
      skill(join(installPath, "skills/go"), "description: x");
      return [{ installPath, ...extra }];
    };
    write(join(home, ".claude/plugins/installed_plugins.json"), JSON.stringify({ plugins: {
      "yes@m": plugin("yes"), "no@m": plugin("no"), "here@m": plugin("here", { projectPath: repo }),
      "there@m": plugin("there", { projectPath: join(root, "else") }),
    } }));
    write(join(home, ".claude/settings.json"), JSON.stringify({ enabledPlugins: { "yes@m": true, "no@m": false, "here@m": true, "there@m": true } }));
    expect(await names("claude")).toEqual(["here:go", "yes:go"]);
  });

  it("does not fail on a settings file that does not parse", async () => {
    skill(join(home, ".claude/skills/a"), "description: x");
    write(join(home, ".claude/settings.json"), "{ bad");
    expect(await names("claude")).toEqual(["a"]);
  });
});

describe("codex", () => {
  it("reads shared, own and system folders, named by the front matter", async () => {
    skill(join(repo, ".agents/skills/x"), "name: shared");
    skill(join(repo, ".codex/skills/own"), "description: x");
    skill(join(home, ".codex/skills/.system/built-in"), "description: x");
    skill(join(home, ".codex/skills/group/deep"), "user-invocable: false");
    skill(join(home, ".codex/skills/.trash/old"), "description: x");
    skill(join(home, ".claude/skills/other"), "description: Not for Codex");
    expect(await names("codex", join(repo))).toEqual(["built-in", "deep", "own", "shared"]);
  });

  it("lists a skill once when a root is a link, and ends a link that loops", async () => {
    skill(join(home, ".codex/skills/one"), "name: first");
    mkdirSync(join(home, ".agents"));
    symlinkSync(join(home, ".codex/skills"), join(home, ".agents/skills"));
    symlinkSync(join(home, ".codex/skills"), join(home, ".codex/skills/loop"));
    expect(await names("codex")).toEqual(["first"]);
  });

  it("reads the newest version of the plugins that Codex loads", async () => {
    const plugin = (path: string, name: string) => skill(join(home, ".codex/plugins/cache", path, "skills", name), "description: x");
    write(join(home, ".codex/config.toml"), '[plugins."mail@openai-curated"]\nenabled = true\n[plugins."mine@local"]\nenabled = true\n[plugins."off@openai-curated-remote"]\nenabled = false\n');
    plugin("openai-curated/mail/1", "send");
    plugin("local/mine/1.9.0", "old");
    plugin("local/mine/1.10.0", "new");
    plugin("local/unknown/1", "no");
    expect(await names("codex")).toEqual(["mail:send", "mine:new"]);
    plugin("openai-curated-remote/drive/1", "docs");
    plugin("openai-curated-remote/off/1", "no");
    expect(await names("codex")).toEqual(["drive:docs", "mine:new"]);
  });
});

it("reads plain, quoted and folded front matter", () => {
  const front = readFrontMatter('---\nname: a\ndescription: >-\n  one\n  two: three\nquoted: "say \\"hi\\""\nsingle: \'it\'\'s\'\nlong: starts\n  and ends\n---\nname: body\n');
  expect(Object.fromEntries(front)).toEqual({ name: "a", description: "one two: three", quoted: 'say "hi"', single: "it's", long: "starts and ends" });
  expect(readFrontMatter("no front matter").size).toBe(0);
});
