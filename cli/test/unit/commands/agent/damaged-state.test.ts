import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { runCli } from "../../../helpers/cli-process.ts";
import { sessionsDir } from "../../../../src/lib/core/paths/yaco-home.ts";
import { statePath } from "../../../../src/lib/core/agent/session-state.ts";

it.each([["capture", "w"], ["send", "w", "hi"], ["kill", "w"]])("%s names a damaged state file", (...args) => {
  mkdirSync(sessionsDir(), { recursive: true });
  writeFileSync(statePath("w"), '{"handle":"w","prov');
  if (args[0] !== "capture") spawnSync("tmux", ["new-session", "-d", "-s", "w", "sleep 60"]);
  const { error } = JSON.parse(runCli(["agent", ...args, "--json"]).stderr);
  expect(error).toMatchObject({ code: "INVALID", message: expect.stringContaining(statePath("w")) });
});
