/** Long flags only. A token with one dash is a boolean flag, so that a caller can pass it on to
 * an agent CLI. */

interface ParsedArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
  /** Tokens after `--`, as they are. */
  rest: string[];
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const rest: string[] = [];

  let i = 0;
  while (i < argv.length) {
    const a = argv[i]!;
    if (a === "--") {
      rest.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const body = a.slice(2);
      const eq = body.indexOf("=");
      if (eq >= 0) {
        flags[body.slice(0, eq)] = body.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("-")) {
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

  return { positional, flags, rest };
}
