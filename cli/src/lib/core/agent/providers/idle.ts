import { listProviders } from "./index.ts";

/** Only the structure: the verbs and the spinner change with the version and the model. */
const BUSY_PATTERNS: readonly RegExp[] = [
  /esc to interrupt/i,
  /\(\d+[smh][^)]*·/, // Timer with "·" separator: "(5s ·", "(57m 19s · ↓ ..."
];

function relevantOutputWindow(output: string, tail: number = 40): string {
  const lines = output.split("\n");
  while (lines.length > 0 && !lines[lines.length - 1]!.trim()) {
    lines.pop();
  }
  return lines.slice(-tail).join("\n");
}

export function showsBusy(output: string): boolean {
  const liveTail = relevantOutputWindow(output, 12);
  return BUSY_PATTERNS.some((pat) => pat.test(liveTail));
}

export function isIdle(output: string): boolean {
  const lastLines = relevantOutputWindow(output);
  if (!lastLines) return false;
  // Only the last ~12 lines: "(0s · esc to interrupt)" from the start of the MCP servers scrolls up
  // and stays in the 40 lines for some seconds.
  if (showsBusy(output)) return false;
  return listProviders().some((p) => p.detection.idlePatterns.some((pat) => pat.test(lastLines)));
}
