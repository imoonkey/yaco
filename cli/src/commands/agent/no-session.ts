import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { isResolvedSessionId } from "../../lib/core/agent/model.ts";
import { readExitReport, readState } from "../../lib/core/agent/session-state.ts";

/** A crashed session has no tmux session, but its state and its last words stay until a kill. */
export function noSession(handle: string): CliError {
  const state = readState(handle);
  if (state?.status !== "crashed") return new CliError(ErrCode.NOT_FOUND, `Session "${handle}" not found`);
  const { provider, sessionId, createdAt, exitCode = "unknown" } = state;
  const goOn = isResolvedSessionId(sessionId) ? `. To go on: yaco agent start ${provider} --resume ${sessionId}` : "";
  const output = readExitReport(handle, createdAt)?.output;
  return new CliError(
    ErrCode.NOT_FOUND,
    `Session "${handle}" crashed (exit ${exitCode})${goOn}${output ? `. Its last output:\n${output}` : ""}`,
    { reason: "CRASHED" },
  );
}
