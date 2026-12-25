/** -> See: `doc/main/cli/align.md` */

export type Role = "CODEX" | "CLAUDE";
export type Vote = "PENDING" | "APPROVE" | "CHANGES";
export type Next = Role | "DONE";

export type VoteEvent = "APPROVE" | "CHANGES";

export interface Status {
  seq: number;
  next: Next;
  codex: Vote;
  claude: Vote;
}

export const OTHER: Record<Role, Role> = { CODEX: "CLAUDE", CLAUDE: "CODEX" };

const VOTES: readonly Vote[] = ["PENDING", "APPROVE", "CHANGES"];

export function isRole(value: string): value is Role {
  return value === "CODEX" || value === "CLAUDE";
}

export function parseStatus(line: string): Status | null {
  const seq = match(line, "SEQ", "[0-9]+");
  const next = match(line, "NEXT");
  const codex = match(line, "CODEX");
  const claude = match(line, "CLAUDE");
  if (seq === null) return null;
  if (next !== "DONE" && !isRole(next ?? "")) return null;
  if (!isVote(codex) || !isVote(claude)) return null;
  return { seq: Number(seq), next: next as Next, codex, claude };
}

export function formatStatus(s: Status): string {
  return `SEQ=${s.seq} NEXT=${s.next} CODEX=${s.codex} CLAUDE=${s.claude}`;
}

export function transition(status: Status, role: Role, vote: VoteEvent): Status {
  const votes: Record<Role, Vote> = { CODEX: status.codex, CLAUDE: status.claude };
  votes[role] = vote;
  if (vote === "CHANGES") votes[OTHER[role]] = "PENDING";

  const bothApprove = votes.CODEX === "APPROVE" && votes.CLAUDE === "APPROVE";
  return {
    seq: status.seq + 1,
    next: bothApprove ? "DONE" : OTHER[role],
    codex: votes.CODEX,
    claude: votes.CLAUDE,
  };
}

function isVote(value: string | null): value is Vote {
  return value !== null && (VOTES as readonly string[]).includes(value);
}

/** On a word boundary, so that `XNEXT=` is not `NEXT=`. */
function match(line: string, key: string, value = "[A-Z]+"): string | null {
  return line.match(new RegExp(`(?:^|\\s)${key}=(${value})(?:\\s|$)`))?.[1] ?? null;
}
