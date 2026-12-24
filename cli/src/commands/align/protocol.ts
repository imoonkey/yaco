/** `SEQ=<n> NEXT=<CODEX|CLAUDE|DONE> CODEX=<vote> CLAUDE=<vote>`. Only the CLI writes this line,
 * so each difference is `malformed` and not a write that is half done. -> See:
 * `doc/main/cli/align.md` */

export type Role = "CODEX" | "CLAUDE";
export type Vote = "PENDING" | "APPROVE" | "CHANGES";
export type Next = Role | "DONE";

/** APPROVE when `final/` did not change. */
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
  const seq = matchInt(line, "SEQ");
  const next = matchToken(line, "NEXT");
  const codex = matchToken(line, "CODEX");
  const claude = matchToken(line, "CLAUDE");
  if (seq === null) return null;
  if (next !== "DONE" && !isRole(next ?? "")) return null;
  if (!isVote(codex) || !isVote(claude)) return null;
  return { seq, next: next as Next, codex, claude };
}

export function formatStatus(s: Status): string {
  return `SEQ=${s.seq} NEXT=${s.next} CODEX=${s.codex} CLAUDE=${s.claude}`;
}

/** CHANGES makes the other role review again; APPROVE of both ends the alignment. The caller
 * makes sure that it is the turn of `role`. */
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
function matchToken(line: string, key: string): string | null {
  const m = line.match(new RegExp(`(?:^|\\s)${key}=([A-Z]+)(?:\\s|$)`));
  return m ? m[1]! : null;
}

function matchInt(line: string, key: string): number | null {
  const m = line.match(new RegExp(`(?:^|\\s)${key}=([0-9]+)(?:\\s|$)`));
  return m ? Number(m[1]) : null;
}
