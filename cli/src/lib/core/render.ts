import { ok, type Result } from "./result.ts";

export const dual = (
  json: boolean,
  data: unknown,
  render: () => string,
): Result<unknown> => ok(json ? data : { text: render() });
