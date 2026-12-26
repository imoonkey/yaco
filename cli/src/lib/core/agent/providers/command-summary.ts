/** Without `$(…)` and backticks: a command in there is one that the row must show. */
const DOLLAR = String.raw`\$(?!\()`;
const WORD = String.raw`(?:"(?:[^"\\$\`]|\\.|${DOLLAR})*"|'[^']*'|${DOLLAR}|[^\s;&|"'$()<>\`])*`;
const ASSIGNMENT = String.raw`[A-Za-z_]\w*=${WORD}`;
const SETUP = new RegExp(
  String.raw`^\s*(?:cd[ \t]+${WORD}|(?:export[ \t]+)?${ASSIGNMENT}(?:[ \t]+${ASSIGNMENT})*|set(?:[ \t]+[-+]?\w+)+)[ \t]*(?:&&|;|\n)\s*(?=\S)`,
);

/** What a command does, without what comes first: the folder, its variables and `set -e`. */
export function commandSummary(command: string): string {
  let rest = command;
  for (let before = ""; before !== rest;) [before, rest] = [rest, rest.replace(SETUP, "")];
  return rest;
}
