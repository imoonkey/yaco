/** Wall time and event-loop stall of a chat transcript page on a real log.
 *
 *    node test/bench/transcript-bench.ts <claude|codex> <path-to-log.jsonl>
 *
 *  `stall` is the longest gap between two turns of a repeating timer while the
 *  read runs: what other work in the same process waits for. `cold` drops the
 *  file from the page cache first (`dd iflag=nocache count=0`, GNU). */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { SessionState } from "../../src/lib/core/agent/model.ts";
import { readChatPage, type ChatCursor } from "../../src/lib/core/agent/providers/transcript.ts";
import { encodeClaudeCwd } from "../../src/lib/core/project/encode.ts";

const [provider, path] = process.argv.slice(2);
if (!provider || !path) throw new Error("usage: transcript-bench.ts <claude|codex> <log.jsonl>");
const log = resolve(path);

// A throwaway home that holds only a link to the log, so the read resolves it.
const home = mkdtempSync(join(tmpdir(), "yaco-transcript-bench-"));
process.on("exit", () => rmSync(home, { recursive: true, force: true }));
process.env["HOME"] = home;
const dir = provider === "claude"
  ? join(home, ".claude", "projects", encodeClaudeCwd("/bench"))
  : join(home, ".codex", "sessions", "2026", "01", "01");
mkdirSync(dir, { recursive: true });
symlinkSync(log, join(dir, basename(log)));
const session = { handle: "bench", provider, sessionPath: "/bench", sessionId: basename(log, ".jsonl") } as SessionState;

async function measure(label: string, cursor: ChatCursor | undefined, cold = false) {
  const walls: number[] = [];
  let stall = 0;
  let page;
  for (let i = 0; i < (cold ? 5 : 20); i++) {
    if (cold) execFileSync("dd", [`if=${log}`, "iflag=nocache", "count=0"], { stdio: "ignore" });
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      stall = Math.max(stall, now - last);
      last = now;
    }, 1);
    const begin = performance.now();
    const result = await readChatPage(session, cursor);
    walls.push(performance.now() - begin);
    await new Promise((resolve) => setTimeout(resolve, 3));
    clearInterval(timer);
    if (!result.ok) throw new Error(result.message);
    if (result.value.logId === null) throw new Error(`the read did not find ${log}`);
    page = result.value;
  }
  walls.sort((a, b) => a - b);
  console.log(
    `${label.padEnd(12)} p50 ${walls[walls.length >> 1]!.toFixed(1)} ms  max ${walls.at(-1)!.toFixed(1)} ms` +
      `  stall ${stall.toFixed(1)} ms  items ${page!.items.length}  bytes ${page!.end - page!.start}`,
  );
  return page!;
}

console.log(`${provider} log, ${(statSync(log).size / 1e6).toFixed(0)} MB`);
const tail = await measure("tail cold", undefined, true);
await measure("tail warm", undefined);
await measure("older page", { before: tail.start });
await measure("empty poll", { after: tail.end });
