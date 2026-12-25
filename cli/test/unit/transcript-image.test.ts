/** The pictures of a prompt, out of the logs of both providers. */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionState } from "../../src/lib/core/agent/model.ts";
import { readChatImage, readChatPage } from "../../src/lib/core/agent/providers/transcript.ts";
import { encodeClaudeCwd } from "../../src/lib/core/project/encode.ts";

const CWD = "/work/demo";
const ID = "11111111-2222-3333-4444-555555555555";
const [RED, BLUE] = [Buffer.from("red picture"), Buffer.from("blue picture")];

let home: string;
let previousHome: string | undefined;
beforeEach(() => {
  previousHome = process.env.HOME;
  process.env.HOME = home = mkdtempSync(join(tmpdir(), "yaco-image-"));
});
afterEach(() => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
});

const lines = (...records: object[]) => records.map((record) => `${JSON.stringify(record)}\n`).join("");
const block = (data: Buffer) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: data.toString("base64") } });
const claude = (...content: object[]) => ({ type: "user", message: { role: "user", content } });
const say = (text: string) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const input = (...images: Buffer[]) => ({
  type: "response_item",
  payload: { type: "message", role: "user", content: images.map((data) => ({ type: "input_image", image_url: `data:image/png;base64,${data.toString("base64")}` })) },
});
const item = (count: number, text = "look") => ({
  type: "event_msg",
  payload: { type: "item_completed", item: { type: "UserMessage", content: [...Array.from({ length: count }, () => ({ type: "local_image", path: "/tmp/gone.png" })), { type: "text", text }] } },
});

function setup(provider: "claude" | "codex", text: string) {
  const dir = provider === "claude" ? join(home, ".claude", "projects", encodeClaudeCwd(CWD)) : join(home, ".codex", "sessions", "2026", "12", "25");
  const logId = provider === "claude" ? ID : `rollout-2026-12-25T00-00-00-${ID}`;
  mkdirSync(dir, { recursive: true });
  const log = join(dir, `${logId}.jsonl`);
  writeFileSync(log, text);
  const session: SessionState = { handle: "demo", provider, sessionPath: CWD, pid: 1, sessionId: ID, status: "idle", createdAt: "2026-12-20T00:00:00Z" };
  const prompts = async () => {
    const page = await readChatPage(session);
    if (!page.ok) throw new Error(page.message);
    return page.value.items.flatMap((shown) => (shown.kind === "user" ? [{ offset: Number.parseInt(shown.key, 10), images: shown.images }] : []));
  };
  const image = async (offset: number, index: number, id = logId) => {
    const read = await readChatImage(session, { logId: id, offset, index });
    return read.ok ? read.value?.toString() ?? null : read.code;
  };
  return { log, session, prompts, image };
}

describe.each([
  ["claude", lines(say("hi"), claude({ type: "text", text: "a [Image #1]" }, block(RED)), claude({ type: "text", text: "no picture" }), claude({ type: "text", text: "b" }, block(BLUE), block(RED)))],
  ["codex", lines(input(RED), item(1), item(0, "no picture"), input(BLUE, RED), { type: "turn_context", payload: {} }, item(2))],
] as const)("%s", (provider, text) => {
  it("each picture is found by the key of its prompt", async () => {
    const { prompts, image } = setup(provider, text);
    const [first, none, last] = await prompts();
    expect([first!.images, none!.images, last!.images]).toEqual([1, undefined, 2]);
    expect(await image(first!.offset, 0)).toBe("red picture");
    expect(await image(last!.offset, 0)).toBe("blue picture");
    expect(await image(last!.offset, 1)).toBe("red picture");
  });

  it("nothing else is a picture", async () => {
    const { prompts, image } = setup(provider, text);
    const [first, none, last] = await prompts();
    expect(await image(first!.offset, 1)).toBeNull();
    expect(await image(none!.offset, 0)).toBeNull();
    expect(await image(last!.offset + 1, 0)).toBeNull(); // Not the start of a record.
    expect(await image(text.length, 0)).toBeNull();
    expect(await image(first!.offset, 0, "another-log")).toBeNull();
  });
});

it("a picture that waited during a turn of Claude", async () => {
  const { prompts, image } = setup("claude", lines({ type: "attachment", attachment: { type: "queued_command", prompt: [{ type: "text", text: "see [Image #1]" }, block(RED)] } }));
  const [prompt] = await prompts();
  expect(prompt!.images).toBe(1);
  expect(await image(prompt!.offset, 0)).toBe("red picture");
});

it("Codex: a message to the model with another count of pictures is not that of the prompt", async () => {
  const { prompts, image } = setup("codex", lines(input(RED), item(2)));
  const [prompt] = await prompts();
  expect(await image(prompt!.offset, 0)).toBeNull();
});

describe("a picture that the agent read", () => {
  const results = async (session: SessionState) => {
    const page = await readChatPage(session);
    if (!page.ok) throw new Error(page.message);
    return page.value.items.flatMap((shown) => (shown.kind === "tool_result" ? [{ offset: Number.parseInt(shown.key, 10), images: shown.images, text: shown.text }] : []));
  };

  it("Claude: is that of its result, and not of a prompt", async () => {
    const { session, prompts, image } = setup("claude", lines(say("hi"), claude({ type: "tool_result", tool_use_id: "t", content: [{ type: "text", text: "two" }, block(RED), block(BLUE)] })));
    expect(await prompts()).toEqual([]);
    const [shown] = await results(session);
    expect(shown).toMatchObject({ images: 2, text: "two" });
    expect([await image(shown!.offset, 0), await image(shown!.offset, 1), await image(shown!.offset, 2)]).toEqual(["red picture", "blue picture", null]);
  });

  it("Claude: is that of its own result, when one record has several", async () => {
    const part = (id: string, ...content: object[]) => ({ type: "tool_result", tool_use_id: id, content });
    const { session, image } = setup("claude", lines(claude(part("a", block(RED)), part("b", { type: "text", text: "no picture" }), part("c", block(BLUE), block(RED)))));
    const page = await readChatPage(session);
    if (!page.ok) throw new Error(page.message);
    expect(page.value.items.map((shown) => shown.kind === "tool_result" && [shown.images, shown.firstImage])).toEqual([[1, undefined], [undefined, undefined], [2, 1]]);
    expect([await image(0, 0), await image(0, 1), await image(0, 2), await image(0, 3)]).toEqual(["red picture", "blue picture", "red picture", null]);
  });

  it("Codex: is in the output of the call. Of a call with several nobody knows which is which", async () => {
    const view = (id: string) => ({ type: "event_msg", payload: { type: "item_completed", item: { type: "ImageView", id, path: "/tmp/gone.png" } } });
    const output = (...images: Buffer[]) => ({ type: "response_item", payload: { type: "custom_tool_call_output", output: input(...images).payload.content } });
    const { session, image } = setup("codex", lines(view("a"), view("b"), output(RED, BLUE), view("c"), output(RED), view("d"), input(BLUE), item(1)));
    const shown = await results(session);
    expect(shown.map(({ images }) => images)).toEqual([1, 1, 1, 1]);
    expect(await Promise.all(shown.map(({ offset }) => image(offset, 0)))).toEqual([null, null, "red picture", null]);
    expect(await image(shown[2]!.offset, 1)).toBeNull();
  });
});

it.each(["claude", "codex"] as const)("a record of %s above 32 MB is not read", async (provider) => {
  const large = Buffer.alloc(25 * 1024 * 1024);
  const { log, image } = setup(provider, "");
  const before = provider === "codex" ? lines(input(large)) : "";
  appendFileSync(log, before + lines(provider === "codex" ? item(1) : claude(block(large))));
  expect(await image(before.length, 0)).toBe(provider === "codex" ? null : "INVALID");
});
