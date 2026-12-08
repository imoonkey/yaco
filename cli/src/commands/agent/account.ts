/** `yaco agent account list|save|use` — saved provider logins and the switch. */

import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { dual } from "../../lib/core/render.ts";
import type { Result } from "../../lib/core/result.ts";
import {
  accountProviderIds,
  listAccounts,
  saveAccount,
  useAccount,
  type ProviderAccounts,
} from "../../lib/core/agent/accounts.ts";

export const ACCOUNT_USAGE = `yaco agent account list [provider] [--json]
yaco agent account save <provider> <name> [--json]
yaco agent account use <provider> <name> [--json]

Keeps more than one subscription login per provider (${accountProviderIds().join(", ")})
in \${YACO_HOME}/accounts/<provider>/<name>.json and switches the machine-wide
login between them.

  list   Show the saved accounts; * marks the live one
  save   Save the live login as <name>
  use    Save the live login back to its own profile, then make <name> live`;

function renderList(entries: ProviderAccounts[]): string {
  return entries
    .map((entry) => {
      const rows = entry.accounts.map(
        (account) => `  ${account.active ? "*" : " "} ${account.name.padEnd(16)} ${account.email ?? ""}`.trimEnd(),
      );
      if (entry.error) rows.push(`  error [${entry.error.code}]: ${entry.error.message}`);
      else if (entry.live === null) rows.push("  (logged out)");
      else if (entry.live && !entry.live.profile) {
        rows.push(`  live login ${entry.live.email ?? ""} is not saved — yaco agent account save ${entry.provider} <name>`);
      }
      return `${entry.provider}\n${rows.join("\n")}\n`;
    })
    .join("\n");
}

export function runAccount(argv: string[], globalJson: boolean): Result<unknown> {
  const json = globalJson || argv.includes("--json");
  const args = argv.filter((arg) => arg !== "--json");
  const unknownFlag = args.find((arg) => arg.startsWith("-"));
  if (unknownFlag) throw new CliError(ErrCode.USAGE, `unknown flag: ${unknownFlag}`);
  const [action, provider, name, ...extra] = args;

  if (action === "list" && name === undefined) {
    const entries = (provider ? [provider] : accountProviderIds()).map(listAccounts);
    return dual(json, entries, () => renderList(entries));
  }
  if ((action === "save" || action === "use") && provider && name && extra.length === 0) {
    if (action === "save") {
      const saved = saveAccount(provider, name);
      return dual(json, saved, () => `saved the ${provider} login ${saved.email ?? ""} as '${name}'\n`);
    }
    const used = useAccount(provider, name);
    return dual(json, used, () =>
      used.changed
        ? `switched ${provider} to '${name}' ${used.email ?? ""}\n${used.notice ?? ""}\n`
        : `${provider} is already on '${name}'\n`,
    );
  }
  throw new CliError(ErrCode.USAGE, ACCOUNT_USAGE);
}
