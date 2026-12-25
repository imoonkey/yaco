import { noSession } from "./no-session.ts";
import { capturePane, hasSession } from "../../lib/core/agent/tmux.ts";
import { stripAnsi, validateName } from "../../lib/core/agent/model.ts";

export async function capture(
  name: string,
  options: { lines?: number; stripAnsiCodes?: boolean },
): Promise<string> {
  validateName(name);
  const includeEscapes = options.stripAnsiCodes === false;
  if (!hasSession(name)) {
    throw noSession(name);
  }

  const output = capturePane(name, options.lines, includeEscapes);
  return options.stripAnsiCodes !== false ? stripAnsi(output) : output;
}
