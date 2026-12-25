/** A bundler does not rewrite `import.meta.url`, so this module must stay one level below the
 * package root in each layout: `src/`, `dist/` and the inlined copy in `dist/yaco.mjs`. */
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));

export function packagedAssetPath(...segments: string[]): string {
  return join(PACKAGE_ROOT, ...segments);
}

export function packageVersion(): string {
  return (JSON.parse(readFileSync(packagedAssetPath("package.json"), "utf-8")) as { version: string }).version;
}

export const SKILLS_DIR_SHAPE = join("agent-config", "global", "skills");
export const PACKAGED_SKILLS_DIR = packagedAssetPath(SKILLS_DIR_SHAPE);

export function listSkillNames(skillsDir: string): string[] {
  return readdirSync(skillsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

/** Not `which yaco`: npm puts the `node_modules/.bin` of a checkout first on PATH, and a hook
 * must not name a checkout. The key of the memo is PATH, because the tests change it. */
const WORKSPACE_SHIM_DIR = join("node_modules", ".bin");
const { X_OK } = constants;

let _pathYaco: { path: string | undefined; found: string | null } | null = null;
function yacoOnPath(): string | null {
  const path = process.env["PATH"];
  const cached = _pathYaco;
  if (cached && cached.path === path) return cached.found;
  let found: string | null = null;
  for (const dir of (path ?? "").split(delimiter)) {
    if (dir.length === 0 || !isAbsolute(dir)) continue;
    if (dir.endsWith(sep + WORKSPACE_SHIM_DIR)) continue;
    const candidate = join(dir, "yaco");
    try {
      accessSync(candidate, X_OK);
      if (!statSync(candidate).isFile()) continue;
    } catch { continue; }
    found = candidate;
    break;
  }
  _pathYaco = { path, found };
  return found;
}

/** Absolute, because hooks and tmux run it later with another PATH. -> See:
 * doc/main/cli/install.md */
export function yacoExecutable(): string {
  const explicit = process.env["YACO_PATH"];
  if (explicit && explicit.length > 0) return explicit;

  const binDir = process.env["YACO_BIN_DIR"];
  if (binDir && binDir.length > 0) {
    const candidate = resolve(binDir, "yaco");
    if (existsSync(candidate)) return candidate;
  }

  return yacoOnPath() ?? packagedAssetPath("bin", "yaco.mjs");
}
