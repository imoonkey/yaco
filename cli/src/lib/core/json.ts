/** One object on one line. A failure envelope goes to stderr. */

export function emit(value: unknown, stream: "stdout" | "stderr" = "stdout"): void {
  const out = stream === "stderr" ? process.stderr : process.stdout;
  out.write(stringify(value) + "\n");
}

/** The keys are sorted, so that the output is always the same. */
export function stringify(value: unknown): string {
  return JSON.stringify(value, sortKeys);
}

function sortKeys(_key: string, value: unknown): unknown {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return value;
  }
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(value as object).sort()) {
    sorted[k] = (value as Record<string, unknown>)[k];
  }
  return sorted;
}
