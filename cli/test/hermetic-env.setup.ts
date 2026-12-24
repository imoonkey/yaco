/** Remove what the calling shell gives to the unit tests, before a test file loads.
 *  The unit suites of `cli` and `app/server` both use it.
 *
 *  - `YACO_*` and the provider homes: a set `YACO_HOME` wins over the home folder that a
 *    test replaces, so the test would write to the store of the user.
 *  - The Git variables that a hook sets: they point each fixture repo at the outer repo.
 *  - tmux: a test gets its own socket, never the server that has the sessions of the user.
 */
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const INHERITED =
  /^(YACO_.*|CLAUDE_CONFIG_DIR|CODEX_HOME|TMUX|TMUX_PANE|GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX))$/;

for (const name of Object.keys(process.env)) {
  if (INHERITED.test(name)) delete process.env[name];
}

// One folder for all runs: Vitest can end a worker without its cleanup.
const tmuxDir = join(tmpdir(), `yaco-test-tmux-${process.getuid?.()}`);
mkdirSync(tmuxDir, { recursive: true });
process.env["TMUX_TMPDIR"] = tmuxDir;
