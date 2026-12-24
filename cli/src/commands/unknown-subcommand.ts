import { CliError, ErrCode } from "../lib/core/errors.ts";

/** The USAGE error for a subcommand that `area` does not have. The usage lines of its
 *  help give the names; a line with "(called by" is internal. */
export function unknownSubcommand(area: string, sub: string | undefined, help: string, hint = ""): CliError {
  const usage = new RegExp(`^  yaco ${area} ([a-z][a-z-]*)(?!.*\\(called by)`, "gm");
  const names = [...new Set([...help.matchAll(usage)].map((match) => match[1]))];
  return new CliError(
    ErrCode.USAGE,
    `unknown subcommand: ${area} ${sub ?? ""}. Use one of: ${names.join(", ")}.${hint} Run \`yaco ${area} --help\`.`,
  );
}
