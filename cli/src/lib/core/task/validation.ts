import { CliError, ErrCode } from "../errors.ts";
import {
  AGENT_HANDLE_RE,
  BLOCK_REASONS,
  ESTIMATES,
  PRIORITIES,
  SLUG_RE,
  WORKSETS,
} from "./model.ts";

function isStringList(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

function invalid(msg: string): never {
  throw new CliError(ErrCode.INVALID, msg);
}

export function validateTypes(data: Record<string, unknown>): void {
  if ("title" in data && typeof data["title"] !== "string") invalid("'title' must be str");
  const description = data["description"] ?? "";
  if (typeof description !== "string") invalid("'description' must be str or null");
  if ("parent" in data) {
    const v = data["parent"];
    if (!(typeof v === "string" || v === null)) invalid("'parent' must be str/NoneType");
  }
  if ("depends" in data) {
    if (!isStringList(data["depends"])) invalid("'depends' must be list of strings");
  }
  if ("state" in data) {
    if (typeof data["state"] !== "string") invalid("'state' must be str");
  }
  if ("workset" in data) {
    if (!(WORKSETS as readonly string[]).includes(data["workset"] as string)) {
      invalid(`workset must be one of: ${[...WORKSETS].sort().join(", ")}`);
    }
  }
  if ("scope" in data) {
    if (!isStringList(data["scope"])) invalid("'scope' must be list of strings");
  }
  if ("requireHumanReview" in data) {
    if (typeof data["requireHumanReview"] !== "boolean") {
      invalid("'requireHumanReview' must be bool");
    }
  }

  for (const key of ["acceptCriteria", "resources"]) {
    const value = data[key];
    if (value === undefined || value === null || typeof value === "string") continue;
    if (!Array.isArray(value)) invalid(`${key} must be str or list[str]`);
    if (!isStringList(value)) invalid(`${key} list items must be strings`);
  }

  if ("priority" in data) {
    if (!(PRIORITIES as readonly string[]).includes(data["priority"] as string)) {
      invalid(`priority must be one of: ${[...PRIORITIES].sort().join(", ")}`);
    }
  }

  if ("agent" in data) {
    invalid("agent is no longer supported; use agents (list of session handles)");
  }

  if ("agents" in data) {
    const agents = data["agents"];
    if (!isStringList(agents)) invalid("agents must be a list of strings");
    for (const handle of agents) {
      if (handle.trim() === "") invalid("agents must not contain empty handles");
      if (!AGENT_HANDLE_RE.test(handle)) {
        invalid("agents handles must match /^[a-zA-Z0-9_-]+$/");
      }
    }
  }

  if ("tags" in data) {
    const tags = data["tags"];
    if (!isStringList(tags)) invalid("tags must be list of strings");
    if (tags.some((x) => x.trim() === "")) {
      invalid("tags must not contain empty or whitespace-only strings");
    }
  }

  if ("estimate" in data) {
    if (!(ESTIMATES as readonly string[]).includes(data["estimate"] as string)) {
      invalid(`estimate must be one of: ${[...ESTIMATES].sort().join(", ")}`);
    }
  }

  if ("blockReason" in data) {
    const reason = data["blockReason"];
    if (reason !== null && !(BLOCK_REASONS as readonly string[]).includes(reason as string)) {
      invalid(
        `blockReason must be one of: ${[...BLOCK_REASONS].sort().join(", ")} (or null to clear)`,
      );
    }
  }

  if ("worktree" in data) {
    const wt = data["worktree"];
    if (wt !== null) {
      if (typeof wt !== "string") invalid("worktree must be a string");
      if (!SLUG_RE.test(wt)) {
        invalid(
          "worktree must be a valid slug (lowercase alphanumeric and hyphens, no leading/trailing hyphens)",
        );
      }
    }
  }
}

export function isAcceptCriteriaBlank(ac: unknown): boolean {
  if (ac === undefined || ac === null) return true;
  if (typeof ac === "string") return ac.trim() === "";
  if (Array.isArray(ac)) {
    if (ac.length === 0) return true;
    return ac.every((x) => typeof x !== "string" || x.trim() === "");
  }
  return true;
}
