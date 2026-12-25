/** -> See: `doc/main/cli/providers.md#composer` */

import type { Dirent } from "node:fs";
import { access, open, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parse as parseToml } from "smol-toml";
import { userHome } from "./provider-home.ts";

export interface ComposerEntry {
  name: string;
  description: string;
}

export interface Composer {
  skillPrefix: "/" | "$";
  filePrefix: "@" | "";
  commands: readonly ComposerEntry[];
  skills: readonly ComposerEntry[];
  /** All commands of the TUI, so that a skill with a similar name does not take their place. */
  builtins: readonly string[];
}

interface SkillRoot {
  path: string;
  depth: number;
  namespace?: string;
  commandFiles?: true;
}

interface ComposerRules extends Omit<Composer, "skills"> {
  roots(cwd: string): Promise<SkillRoot[]>;
  nameOf(front: Map<string, string>, place: string): string | null;
  hidden(cwd: string): Promise<(name: string, file: string) => boolean>;
}

type Json = any;

const words = (text: string): string[] => text.trim().split(/\s+/);

const DESCRIPTION_MAX = 200;
const FRONT_MATTER_BYTES = 16 * 1024;
const CONFIG_BYTES = 4 * 1024 * 1024;
const MAX_DIRS = 2000;
const MAX_SKILLS = 2000;
const OPEN_FILES = 32;

/** A few at a time: each one can hold a file open. */
async function inBatches<T, R>(items: readonly T[], run: (item: T) => Promise<R[]>): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += OPEN_FILES) {
    results.push(...(await Promise.all(items.slice(i, i + OPEN_FILES).map(run))).flat());
  }
  return results;
}

/** Only a regular file: a pipe would never end. Null when it cannot be read: the provider then
 * loads nothing too. */
async function readStart(path: string, maxBytes: number): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return null;
    const file = await open(path);
    try {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(Math.min(info.size, maxBytes)));
      return buffer.toString("utf-8", 0, bytesRead);
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

async function readConfig(path: string, parse: (text: string) => Json = JSON.parse): Promise<Json> {
  const text = await readStart(path, CONFIG_BYTES);
  if (text === null) return {};
  try {
    return parse(text) ?? {};
  } catch {
    return {};
  }
}

async function listDir(path: string): Promise<Dirent[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => !entry.name.startsWith("."));
}

async function isDirectory(path: string, entry: Dirent): Promise<boolean> {
  if (!entry.isSymbolicLink()) return entry.isDirectory();
  return stat(path).then((info) => info.isDirectory(), () => false);
}

const ancestors = (dir: string): string[] => (dirname(dir) === dir ? [dir] : [dir, ...ancestors(dirname(dir))]);

async function projectDirs(cwd: string, markers: readonly string[] = [".git"]): Promise<string[]> {
  const dirs = ancestors(cwd);
  const has = (path: string) => access(path).then(() => true, () => false);
  const isRoot = await Promise.all(dirs.map(async (dir) =>
    (await Promise.all(markers.map((marker) => has(join(dir, marker))))).includes(true)));
  return dirs.slice(0, Math.max(isRoot.indexOf(true), 0) + 1);
}

export function readFrontMatter(text: string): Map<string, string> {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const values = new Map<string, string>();
  const blocks = new Set<string>();
  let key: string | undefined;
  for (const line of block.split(/\r?\n/)) {
    const start = /^([\w-]+):\s*(.*)$/.exec(line);
    if (start) {
      key = start[1]!;
      const isBlock = /^[>|][+-]?\d?$/.test(start[2]!.trim());
      if (isBlock) blocks.add(key);
      values.set(key, isBlock ? "" : start[2]!);
    } else if (key !== undefined && /^\s+\S/.test(line)) {
      values.set(key, `${values.get(key)} ${line.trim()}`);
    }
  }
  for (const [name, value] of values) values.set(name, blocks.has(name) ? value.trim() : scalar(value.trim()));
  return values;
}

function scalar(value: string): string {
  const double = /^"((?:[^"\\]|\\.)*)"/.exec(value);
  if (double) return double[1]!.replace(/\\(["\\])/g, "$1");
  const single = /^'((?:[^']|'')*)'/.exec(value);
  return single ? single[1]!.replaceAll("''", "'") : value.replace(/(^|\s)#.*$/, "").trim();
}

interface Found {
  file: string;
  name: string;
  namespace?: string;
}

async function findEntries(root: SkillRoot): Promise<Found[]> {
  const seen = new Set<string>();
  const isEntry = (name: string) => (root.commandFiles ? name.endsWith(".md") : name === "SKILL.md");
  const visit = async (dir: string, prefix: string, depth: number): Promise<Found[]> => {
    const real = await realpath(dir).catch(() => null);
    if (real === null || seen.has(real) || seen.size >= MAX_DIRS) return [];
    seen.add(real);
    const entries = (await listDir(dir)).filter((entry) => isEntry(entry.name) || !entry.isFile());
    const found = await Promise.all(entries.map(async (entry): Promise<Found[]> => {
      const path = join(dir, entry.name);
      if (await isDirectory(path, entry)) return depth > 0 ? visit(path, `${prefix}${entry.name}:`, depth - 1) : [];
      if (!isEntry(entry.name)) return [];
      const name = root.commandFiles ? prefix + entry.name.slice(0, -3) : basename(dir);
      return [{ file: path, name, namespace: root.namespace }];
    }));
    return found.flat();
  };
  return visit(root.path, "", root.depth);
}

type Entry = ComposerEntry & { file: string };

async function readEntry({ file, name, namespace }: Found, nameOf: ComposerRules["nameOf"]): Promise<Entry[]> {
  const text = await readStart(file, FRONT_MATTER_BYTES);
  if (text === null) return [];
  const front = readFrontMatter(text);
  const own = nameOf(front, name);
  if (own === null) return [];
  return [{
    name: namespace ? `${namespace}:${own}` : own,
    description: (front.get("description") ?? "").slice(0, DESCRIPTION_MAX),
    file: await realpath(file).catch(() => file),
  }];
}

const NESTED_DEPTH = 6;

function claudeRoots(dir: string, namespace?: string): SkillRoot[] {
  return [
    { path: join(dir, "skills"), depth: 1, namespace },
    { path: join(dir, "commands"), depth: NESTED_DEPTH, namespace, commandFiles: true },
  ];
}

async function claudeSetting(cwd: string, key: string): Promise<Record<string, unknown>> {
  const project = (await projectDirs(cwd)).at(-1)!;
  const files = await Promise.all([
    join(userHome(), ".claude", "settings.json"),
    join(project, ".claude", "settings.json"),
    join(project, ".claude", "settings.local.json"),
  ].map((path) => readConfig(path)));
  return Object.assign({}, ...files.map((settings) => settings[key]));
}

async function claudePluginRoots(cwd: string): Promise<SkillRoot[]> {
  const [enabled, installed] = await Promise.all([
    claudeSetting(cwd, "enabledPlugins"),
    readConfig(join(userHome(), ".claude", "plugins", "installed_plugins.json")),
  ]);
  const inProject = new Set(await projectDirs(cwd));
  return Object.entries<Json>(installed.plugins ?? {}).flatMap(([id, installs]) => {
    if (enabled[id] !== true || !Array.isArray(installs)) return [];
    const install = installs.find((one: Json) => one && (!one.projectPath || inProject.has(one.projectPath)));
    return typeof install?.installPath === "string" ? claudeRoots(install.installPath, id.split("@")[0]) : [];
  });
}

const CODEX_REMOTE_MARKETPLACE = "openai-curated-remote";

const codexConfig = (): Promise<Json> => readConfig(join(userHome(), ".codex", "config.toml"), parseToml);

const strings = (value: Json): string[] => [value].flat().filter((one) => typeof one === "string");

async function codexPluginRoots(config: Json): Promise<SkillRoot[]> {
  const cache = join(userHome(), ".codex", "plugins", "cache");
  const marketplaces = (await listDir(cache)).map((entry) => entry.name);
  // Codex installs the remote ones without a word in the config, and drops the local copies of the
  // same catalog when it has them.
  const loaded = marketplaces.includes(CODEX_REMOTE_MARKETPLACE)
    ? marketplaces.filter((name) => name !== "openai-curated")
    : marketplaces;
  const plugins = await inBatches(loaded, async (marketplace) =>
    (await listDir(join(cache, marketplace))).map(({ name }) => ({ marketplace, name })));
  return inBatches(plugins, async ({ marketplace, name }): Promise<SkillRoot[]> => {
    const enabled = config.plugins?.[`${name}@${marketplace}`]?.enabled ?? marketplace === CODEX_REMOTE_MARKETPLACE;
    if (!enabled) return [];
    const versions = (await listDir(join(cache, marketplace, name))).map((entry) => entry.name);
    const newest = versions.sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1);
    if (!newest) return [];
    const plugin = join(cache, marketplace, name, newest);
    const { skills } = await readConfig(join(plugin, ".codex-plugin", "plugin.json"));
    return strings(skills ?? "skills").map((path) => ({ path: resolve(plugin, path), depth: NESTED_DEPTH, namespace: name }));
  });
}

const COMPOSER_RULES = new Map<string, ComposerRules>([
  ["claude", {
    skillPrefix: "/",
    filePrefix: "@",
    commands: [
      { name: "compact", description: "Summarize the conversation to free context" },
      { name: "clear", description: "Start a new conversation with an empty context" },
      { name: "context", description: "Show what fills the context" },
    ],
    builtins: words(`
      access add-dir advisor agents artifacts autocompact background branch btw buddy bug cd changelog
      chrome clear color compact config context copy cost diff doctor effort exit export fast feedback
      focus fork goal help hooks ide import init insights install-github-app install-slack-app
      keybindings list-agents login logout mcp memory mobile model notifications output-style passes
      permissions plan plugin powerup privacy-settings rate-limit-options recap release-notes
      reload-plugins reload-skills remote-control remote-env rename restart resume review rewind sandbox
      scroll-speed skills snow status statusline stickers subtask tasks teleport terminal-setup theme
      tui upgrade usage usage-credits voice web-setup workflows
    `),
    nameOf: (front, place) => (front.get("user-invocable") === "false" ? null : place),
    roots: async (cwd) => [
      ...claudeRoots(join(userHome(), ".claude")),
      ...(await projectDirs(cwd)).flatMap((dir) => claudeRoots(join(dir, ".claude"))),
      ...await claudePluginRoots(cwd),
    ],
    hidden: async (cwd) => {
      const overrides = await claudeSetting(cwd, "skillOverrides");
      return (name) => overrides[name] === "off";
    },
  }],
  ["codex", {
    skillPrefix: "$",
    filePrefix: "",
    // `/status` and others open a panel, which takes the keys of the next message.
    commands: [
      { name: "compact", description: "Summarize the conversation to free context" },
      { name: "clear", description: "Start a new conversation with an empty context" },
    ],
    builtins: words(`
      agents approve archive cd clear compact config copy daemon daybreak delete diff exit experimental
      export fast feedback fork goal hooks ide import init keymap logout mcp memories mention model new
      permissions persistent pets plan plugins presets ps pwd raw rc recap rename resume review side
      skills status statusline stop theme title tui usage vim voice warnings worktree
    `),
    nameOf: (front, place) => (front.get("description") ? front.get("name") || place : null),
    roots: async (cwd) => {
      const home = userHome();
      const config = await codexConfig();
      const markers = config.project_root_markers;
      const paths = [
        ...(await projectDirs(cwd, markers && strings(markers))).flatMap((dir) => [join(dir, ".agents", "skills"), join(dir, ".codex", "skills")]),
        join(home, ".codex", "skills"),
        join(home, ".agents", "skills"),
        join(home, ".codex", "skills", ".system"),
      ];
      return [...paths.map((path) => ({ path, depth: NESTED_DEPTH })), ...await codexPluginRoots(config)];
    },
    hidden: async () => {
      const rules = [(await codexConfig()).skills?.config ?? []].flat().filter((rule: Json) => rule);
      const files = await Promise.all(rules.map(({ path }: Json) =>
        (typeof path === "string" ? realpath(path).catch(() => path) : null)));
      return (name, file) =>
        rules.findLast((rule: Json, i: number) => rule.name === name || files[i] === file)?.enabled === false;
    },
  }],
]);

export async function readComposer(providerId: string, cwd: string): Promise<Composer | null> {
  const rules = COMPOSER_RULES.get(providerId);
  if (!rules) return null;
  const [roots, hidden] = await Promise.all([rules.roots(cwd), rules.hidden(cwd)]);
  const found = (await Promise.all(roots.map(findEntries))).flat();
  const entries = await inBatches(found.slice(0, MAX_SKILLS), (one) => readEntry(one, rules.nameOf));

  const files = new Set<string>();
  const names = new Set(rules.skillPrefix === "/" ? rules.commands.map((command) => command.name) : []);
  const skills = entries.filter(({ name, file }) => {
    if (hidden(name, file) || /\s/.test(name) || names.has(name) || files.has(file)) return false;
    names.add(name);
    files.add(file);
    return true;
  });
  return {
    skillPrefix: rules.skillPrefix,
    filePrefix: rules.filePrefix,
    commands: rules.commands,
    builtins: rules.builtins,
    skills: skills
      .map(({ name, description }) => ({ name, description }))
      .sort((a, b) => a.name.localeCompare(b.name, "en")),
  };
}
