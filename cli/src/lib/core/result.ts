export type Ok<T> = { ok: true; value: T };
export type Err = {
  ok: false;
  code: string;
  message: string;
  details?: unknown;
};
export type Result<T> = Ok<T> | Err;

export function ok<T>(value: T): Ok<T> {
  return { ok: true, value };
}

export function err(code: string, message: string, details?: unknown): Err {
  return details === undefined
    ? { ok: false, code, message }
    : { ok: false, code, message, details };
}

export function isOk<T>(r: Result<T>): r is Ok<T> {
  return r.ok === true;
}

export function isErr<T>(r: Result<T>): r is Err {
  return r.ok === false;
}
