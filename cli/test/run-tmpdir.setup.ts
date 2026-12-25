/** One temporary folder for a test run. When the run ends it is deleted, with the tmux servers
 *  in it, so a test that fails or is killed leaves nothing. The suites of `cli`, `app/server`
 *  and `codex-transcribe` all use it.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";

export default function ownTmpdir(): void {
  // Not in `tmpdir()`: that is long on macOS, and the path of a tmux socket has about 100 characters at most.
  const dir = realpathSync(mkdtempSync("/tmp/yaco-test-"));
  process.env["TMPDIR"] = dir;
  // Not a teardown: Vitest calls that while tests can still run, and tmux without its folder takes the server of the user.
  process.once("exit", () => {
    const { stdout } = spawnSync("find", [dir, "-type", "s"], { encoding: "utf-8" });
    for (const socket of stdout.split("\n").filter(Boolean)) spawnSync("tmux", ["-S", socket, "kill-server"], { timeout: 5000 });
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
}
