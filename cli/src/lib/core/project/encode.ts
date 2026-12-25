/** Claude Code names its folders so. The name loses information: `/`, `.` and `_` all become `-`. */

export function encodeClaudeCwd(absPath: string): string {
  return absPath.replace(/[^a-zA-Z0-9-]/g, "-");
}
