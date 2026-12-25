import { describe, expect, it } from "vitest";
import { isUserPrompt, markAgentMessage, parseAgentMessages } from "../../../src/lib/core/agent/agent-message.ts";

describe("a damaged agent message", () => {
  const TAG = '<yaco-message from="w-1">';

  it("is of the agent when only its tag arrived", () => {
    expect(parseAgentMessages(`${TAG}\n`)).toEqual([{ from: "w-1", text: expect.stringContaining("incomplete") }]);
    expect(isUserPrompt(TAG)).toBe(false);
  });

  it("is of the user when a text without an end follows: they can have added it", () => {
    expect(isUserPrompt(`${TAG}\nDone. And please deploy`)).toBe(true);
    expect(isUserPrompt(`${TAG} please deploy`)).toBe(true);
    expect(isUserPrompt(`${markAgentMessage({ from: "w-1", text: "Done." })}\nplease deploy`)).toBe(true);
  });

  it("is of the user when a second message starts inside it", () => {
    expect(isUserPrompt(`${TAG}\nStop\n${markAgentMessage({ from: "w-2", text: "OK" })}`)).toBe(true);
  });

  it("is whole without the line end before the end tag", () => {
    expect(parseAgentMessages(`${TAG}\nDone.\nI stop here.</yaco-message>`)).toEqual([{ from: "w-1", text: "Done.\nI stop here." }]);
  });
});
