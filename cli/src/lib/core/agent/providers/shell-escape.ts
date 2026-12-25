export function shellEscape(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

/** For an argument of `tmux new-session`: a last `;` would end the command there. */
export const tmuxArg = (s: string): string => shellEscape(s.replace(/;$/, "\\;"));
