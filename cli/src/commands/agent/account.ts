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
yaco agent account save <provider> [--json]
yaco agent account use <provider> <name> [--json]

Keeps more than one subscription login per provider (${accountProviderIds().join(", ")})
in \${YACO_HOME}/accounts/<provider>/<name>.json and switches the machine-wide
login between them. <name> is the login's email; \`use\` also takes a unique
prefix of it.

  list   Show the saved accounts; * marks the live one
  save   Save the live login to its own profile now (\`yaco agent usage\`,
         which an open app page polls, also does this)
  use    Save the live login to its own profile, then make <name> live`;

function renderList(entries: ProviderAccounts[]): string {
  return entries
    .map((entry) => {
      const rows = entry.accounts.map(
        (account) => `  ${account.active ? "*" : " "} ${account.name}`,
      );
      if (entry.error) rows.push(`  error [${entry.error.code}]: ${entry.error.message}`);
      else if (entry.live === null) rows.push("  (logged out)");
      else if (entry.live && !entry.live.profile) {
        rows.push(`  live login ${entry.live.email ?? ""} is not saved — yaco agent account save ${entry.provider}`);
      }
      return `${entry.provider}\n${rows.join("\n")}\n`;
    })
    .join("\n");
}

export async function runAccount(argv: string[], globalJson: boolean): Promise<Result<unknown>> {
  const json = globalJson || argv.includes("--json");
  const args = argv.filter((arg) => arg !== "--json");
  const unknownFlag = args.find((arg) => arg.startsWith("-"));
  if (unknownFlag) throw new CliError(ErrCode.USAGE, `unknown flag: ${unknownFlag}`);
  const [action, provider, name, ...extra] = args;

  if (action === "list" && name === undefined) {
    const entries = (provider ? [provider] : accountProviderIds()).map(listAccounts);
    return dual(json, entries, () => renderList(entries));
  }
  if (action === "save" && provider && name === undefined) {
    const saved = await saveAccount(provider);
    return dual(json, saved, () => `saved the ${provider} login as '${saved.name}'\n`);
  }
  if (action === "use" && provider && name && extra.length === 0) {
    const used = await useAccount(provider, name);
    return dual(json, used, () =>
      used.changed
        ? `switched ${provider} to '${used.active}'\n${used.notice ?? ""}\n`
        : `${provider} is already on '${used.active}'\n`,
    );
  }
  throw new CliError(ErrCode.USAGE, ACCOUNT_USAGE);
}
