/** The providers call it for each event, also in a session that yaco does not manage: it then
 * does nothing and gives no error. */
import { readFileSync } from "fs";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { ok, type Result } from "../../lib/core/result.ts";
import {
  runHookEvent,
  type HookInput,
} from "../../lib/core/agent/hook-event.ts";

const HELP = `yaco agent hook-event <EventName>

Provider hook entry point. Reads JSON event payload from stdin, updates the
session state file for the live tmux session.

This command is invoked by the provider hook runner (Claude / Codex). Most
users do not run it directly.
`;

export async function handleHookEvent(
  argv: string[],
): Promise<Result<unknown>> {
  if (argv[0] === "--help" || argv[0] === "-h") {
    return ok({ help: HELP });
  }

  const eventName = argv[0];
  if (!eventName) {
    throw new CliError(
      ErrCode.USAGE,
      "yaco agent hook-event requires an EventName positional",
    );
  }

  let input: HookInput = {};
  try {
    const raw = readFileSync(0, "utf-8");
    if (raw.trim().length > 0) {
      input = JSON.parse(raw) as HookInput;
    }
  } catch {
    // No input or bad JSON is no error.
    return ok({ event: eventName, applied: false, reason: "no-input" });
  }

  await runHookEvent(eventName, input);
  return ok({ event: eventName, applied: true });
}

/** Started by `bin/yaco.mjs`. A failure never blocks the agent loop. */
export async function runHook(argv: string[]): Promise<never> {
  try {
    await handleHookEvent(argv);
  } catch { /* the provider must not see it */ }
  process.exit(0);
}
