import { homedir } from "node:os";
import { join } from "node:path";

/** Read at each call, so that a test can change `HOME`. -> See: `doc/main/cli/exports.md` */
export function userHome(): string {
  const env = process.env["HOME"];
  return env && env.length > 0 ? env : homedir();
}

export function codexModelsPath(): string {
  return join(userHome(), ".codex", "models_cache.json");
}

export function codexDbPath(): string {
  return join(userHome(), ".codex", "state_5.sqlite");
}
