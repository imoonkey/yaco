import { CliError, ErrCode } from "./errors.ts";

/** The value of `--flag value` or `--flag=value` at `argv[at]`, with the index of its last part. Null
 * for any other argument. */
export function flagValue(argv: string[], at: number, flag: string): { value: string; last: number } | null {
  const arg = argv[at]!;
  const isInline = arg.startsWith(`${flag}=`);
  if (arg !== flag && !isInline) return null;
  const value = isInline ? arg.slice(flag.length + 1) : argv[at + 1];
  if (!value) throw new CliError(ErrCode.USAGE, `${flag} requires a value`);
  return { value, last: isInline ? at : at + 1 };
}

interface ParsedArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  let i = 0;
  while (i < argv.length) {
    const a = argv[i]!;
    if (a === "--") break;
    if (a.startsWith("--")) {
      const body = a.slice(2);
      const eq = body.indexOf("=");
      if (eq >= 0) {
        flags[body.slice(0, eq)] = body.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        if (body === "json" || next === undefined || next.startsWith("-")) {
          flags[body] = true;
        } else {
          flags[body] = next;
          i++;
        }
      }
    } else if (a.startsWith("-") && a.length > 1) {
      flags[a.slice(1)] = true;
    } else {
      positional.push(a);
    }
    i++;
  }

  return { positional, flags };
}
