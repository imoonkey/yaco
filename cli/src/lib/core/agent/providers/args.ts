/** Passthrough-arg helpers shared by provider command adapters. */

/** True when any permission-related flag is present (prefix match handles
 *  `--flag=value`). When present, the provider's default permission flag is
 *  not injected. */
export function hasPermissionFlag(args: readonly string[], flags: readonly string[]): boolean {
  return args.some((arg) => flags.some((flag) => arg === flag || arg.startsWith(flag + "=")));
}

/** True when args already carry a name flag (`--name`, `--name=`, `-n`). */
export function hasNameFlag(args: readonly string[]): boolean {
  return args.some((arg) => arg === "--name" || arg === "-n" || arg.startsWith("--name="));
}

/** Strip `--name` / `-n` (and their values) for providers that reject them. */
export function stripNameFlag(args: readonly string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--name" || arg === "-n") {
      i++; // skip value
    } else if (arg.startsWith("--name=")) {
      // skip
    } else {
      result.push(arg);
    }
  }
  return result;
}

/** Where the first argument that is no flag stands: a subcommand or the prompt. Without
 *  `valueFlags` only a name is skipped: what is behind another flag can be the value of that. */
export function firstWordIndex(args: readonly string[], valueFlags?: readonly string[]): number {
  let i = 0;
  while (valueFlags ? args[i]?.startsWith("-") : hasNameFlag(args.slice(i, i + 1))) {
    i += args[i] === "--name" || args[i] === "-n" || valueFlags?.includes(args[i]!) ? 2 : 1;
  }
  return i;
}

/** Where `resume <id>` stands as the subcommand, else -1. */
function resumeIndex(args: readonly string[], valueFlags?: readonly string[]): number {
  const i = firstWordIndex(args, valueFlags);
  const id = args[i + 1];
  return args[i] === "resume" && id !== undefined && !id.startsWith("-") ? i : -1;
}

/** Extract a resume id from passthrough args — flag form (`--resume <id>`,
 *  `--resume=<id>`) or positional `resume <id>`. `valueFlags`: the flags of the provider
 *  that take the next argument. */
export function extractResume(args: readonly string[], valueFlags?: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--resume" && i + 1 < args.length) return args[i + 1];
    if (arg.startsWith("--resume=")) return arg.slice("--resume=".length);
  }
  const at = resumeIndex(args, valueFlags);
  return at < 0 ? undefined : args[at + 1];
}

/** Remove the resume flag+value or positional `resume <id>` from args. */
export function stripResume(args: readonly string[], valueFlags?: readonly string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--resume") { i++; continue; }
    if (arg.startsWith("--resume=")) continue;
    result.push(arg);
  }
  const at = resumeIndex(result, valueFlags);
  return at < 0 ? result : result.toSpliced(at, 2);
}
