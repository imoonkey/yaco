import { describe, expect, it } from "vitest";
import { handleInstall } from "../../../src/commands/install.ts";

describe("yaco install --help", () => {
  it("prints the help also after another flag, and does not install", async () => {
    const result = await handleInstall(["--dry-run", "--help"], { json: false });
    expect(result).toMatchObject({ ok: true, value: { help: expect.stringContaining("yaco install [options]") } });
  });
});
