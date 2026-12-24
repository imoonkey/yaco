/** `render` runs only without `--json`. A command that streams, or has its own output
 * (`output-follow`, `align wait`, `doctor`, `gate`), does not use this. */

import { ok, type Result } from "./result.ts";

export const dual = (
  json: boolean,
  data: unknown,
  render: () => string,
): Result<unknown> => ok(json ? data : { text: render() });
