import type { KnownFlags } from "./types.ts";

export function hasPermissionFlag(args: readonly string[], flags: readonly string[]): boolean {
  return args.some((arg) => flags.some((flag) => arg === flag || arg.startsWith(flag + "=")));
}

export function hasNameFlag(args: readonly string[]): boolean {
  return args.some((arg) => arg === "--name" || arg === "-n" || arg.startsWith("--name="));
}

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

/** Without `valueFlags` only a name is skipped: what is behind another flag can be the value of
 * that. */
export function firstWordIndex(args: readonly string[], valueFlags?: readonly string[]): number {
  let i = 0;
  while (valueFlags ? args[i]?.startsWith("-") : hasNameFlag(args.slice(i, i + 1))) {
    i += args[i] === "--name" || args[i] === "-n" || valueFlags?.includes(args[i]!) ? 2 : 1;
  }
  return i;
}

/** The flags in `args` that a restore gives again: not the name, the conversation and the prompt.
 * `known` tells how many values a flag has. Undefined when one is not in it: the words after it
 * can be its values, and one that is left out can be a limit. */
export function startFlagsOf(args: readonly string[], known: KnownFlags, valueFlags?: readonly string[]): string[] | undefined {
  const rest = stripNameFlag(stripResume(args, valueFlags)).filter((arg) => arg !== "--fork-session");
  const flags: string[] = [];
  let prompts = 0;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (!arg.startsWith("-")) {
      if (++prompts > 1) return undefined;
      continue;
    }
    if (arg === "--") return rest.length - i - 1 + prompts > 1 ? undefined : flags;
    const [name] = arg.split("=", 1) as [string];
    const values = Object.hasOwn(known, name) ? known[name]! : undefined;
    if (values === undefined) return undefined;
    const count = name === arg ? values : 0;
    if (i + count >= rest.length) return undefined;
    flags.push(...rest.slice(i, i + count + 1));
    i += count;
  }
  return flags;
}

export function withoutFlags(flags: readonly string[], names: readonly string[], known: KnownFlags): string[] {
  const kept: string[] = [];
  for (let i = 0; i < flags.length; i++) {
    const [name] = flags[i]!.split("=", 1) as [string];
    const count = name === flags[i] ? known[name] ?? 0 : 0;
    if (!names.includes(name)) kept.push(...flags.slice(i, i + count + 1));
    i += count;
  }
  return kept;
}

function resumeIndex(args: readonly string[], valueFlags?: readonly string[]): number {
  const i = firstWordIndex(args, valueFlags);
  const id = args[i + 1];
  return args[i] === "resume" && id !== undefined && !id.startsWith("-") ? i : -1;
}

/** The flag, or `resume <id>` as the subcommand. `valueFlags`: the flags of the provider that
 * take the next argument. */
export function extractResume(args: readonly string[], valueFlags?: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--resume" && i + 1 < args.length) return args[i + 1];
    if (arg.startsWith("--resume=")) return arg.slice("--resume=".length);
  }
  const at = resumeIndex(args, valueFlags);
  return at < 0 ? undefined : args[at + 1];
}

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
