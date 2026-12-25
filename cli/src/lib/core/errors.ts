import { err, type Err } from "./result.ts";

export const ErrCode = {
  USAGE: "USAGE",
  NOT_FOUND: "NOT_FOUND",
  INVALID: "INVALID",
  CONFLICT: "CONFLICT",
  IO: "IO",
  TIMEOUT: "TIMEOUT",
  RATE_LIMIT: "RATE_LIMIT",
  ENV: "ENV",
  LOCK: "LOCK",
  INTERNAL: "INTERNAL",
} as const;

export type ErrCode = (typeof ErrCode)[keyof typeof ErrCode];

export class CliError extends Error {
  public readonly code: ErrCode;
  public readonly details?: unknown;

  constructor(code: ErrCode, message: string, details?: unknown) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.details = details;
  }

  toResult(): Err {
    return err(this.code, this.message, this.details);
  }
}

export function toErr(thrown: unknown): Err {
  if (thrown instanceof CliError) return thrown.toResult();
  if ((thrown as NodeJS.ErrnoException | null)?.syscall === "uv_cwd") {
    return err(ErrCode.ENV, "the current folder was deleted — `cd` to one that exists");
  }
  if (thrown instanceof Error) return err(ErrCode.INTERNAL, thrown.message);
  return err(ErrCode.INTERNAL, String(thrown));
}

export function exitCodeFor(code: string): number {
  switch (code) {
    case ErrCode.USAGE:
      return 2;
    case ErrCode.ENV:
      return 3;
    case ErrCode.LOCK:
      return 4;
    case ErrCode.INTERNAL:
      return 5;
    case ErrCode.NOT_FOUND:
    case ErrCode.INVALID:
    case ErrCode.CONFLICT:
    case ErrCode.IO:
    case ErrCode.TIMEOUT:
    case ErrCode.RATE_LIMIT:
      return 1;
    default:
      return 5;
  }
}
