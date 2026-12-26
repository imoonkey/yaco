import { describe, it, expect } from "vitest";

import { PENDING_SESSION_ID } from "../src/lib/core/agent/model.ts";

describe("PENDING_SESSION_ID", () => {
  it("is a non-UUID sentinel", () => {
    expect(PENDING_SESSION_ID).toBe("pending:awaiting-first-prompt");
    expect(PENDING_SESSION_ID).not.toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });
});
