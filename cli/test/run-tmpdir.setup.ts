/** One temporary folder for a test run. At the end of the run it is deleted, with the tmux
 *  servers in it, so a test that fails or is killed leaves nothing. The suites of `cli`,
 *  `app/server` and `codex-transcribe` all use it.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

export default function ownTmpdir(): () => void {
  // Not in `tmpdir()`: that is long on macOS, and the path of a tmux socket has about 100 characters at most.
  const dir = realpathSync(mkdtempSync("/tmp/yaco-test-"));
  process.env["TMPDIR"] = dir;
  return () => {
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isSocket()) spawnSync("tmux", ["-S", join(entry.parentPath, entry.name), "kill-server"], { timeout: 5000 });
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
}
