import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { CLI_ENTRY } from "../helpers/cli-process.ts";

/** Run the CLI into a pipe whose reader ends at once; gives what is left on stderr, and the exit code. */
function intoClosedPipe(redirect: string, ...args: string[]): { stderr: string; code: string } {
  const script = `"$@" ${redirect} | true; echo "\${PIPESTATUS[0]}"`;
  const r = spawnSync("bash", ["-c", script, "bash", process.execPath, CLI_ENTRY, ...args], { encoding: "utf-8" });
  return { stderr: r.stderr, code: r.stdout.trim() };
}

describe("a closed pipe", () => {
  it("on stdout ends the command quietly", () => {
    expect(intoClosedPipe("", "paths", "runtime", "--json")).toEqual({ stderr: "", code: "0" });
  });

  it("on stderr keeps the exit code of the error", () => {
    expect(intoClosedPipe("2>&1 >/dev/null", "no-such-area")).toEqual({ stderr: "", code: "2" });
  });
});
