/** Each relative link in the tracked docs has a target, and each `#anchor` a heading.
 *  The history files are not included: they record what was true on their dates. */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));

const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: REPO, encoding: "utf-8", maxBuffer: 1 << 26 })
  .split("\0")
  .filter((file) => file && existsSync(join(REPO, file)));

/** The files that a clone has, and their directories. */
const targets = new Set(["."]);
for (const file of tracked) {
  for (let path = file; path !== "."; path = dirname(path)) targets.add(path);
}

const docs = tracked.filter((file) => file.endsWith(".md") && !/progress/i.test(file));

/** The text without fenced blocks, where `#` and `](` are not markdown. */
const prose = (file: string) => readFileSync(join(REPO, file), "utf-8").replace(/^\s*(```|~~~)[\s\S]*?^\s*\1.*$/gm, "");

/** The heading ids that GitHub gives. */
function anchors(file: string): Set<string> {
  const ids = new Set<string>();
  for (const [, heading] of prose(file).matchAll(/^#+ (.*)$/gm)) {
    const id = heading!
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_\- ]/gu, "")
      .replace(/ /g, "-");
    let unique = id;
    for (let n = 1; ids.has(unique); n++) unique = `${id}-${n}`;
    ids.add(unique);
  }
  return ids;
}

function brokenLinks(file: string): string[] {
  const links = [...prose(file).matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]!);
  return links.filter((link) => {
    if (/^\w+:/.test(link)) return false;
    const [path, anchor] = link.split("#");
    const target = path ? normalize(join(dirname(file), path)).replace(/\/$/, "") : file;
    if (!targets.has(target)) return true;
    return Boolean(anchor) && target.endsWith(".md") && !anchors(target).has(anchor!);
  });
}

describe("links in the docs", () => {
  it("resolve", () => {
    expect(docs.length).toBeGreaterThan(20);
    const broken = docs.flatMap((file) => brokenLinks(file).map((link) => `${file}: ${link}`));
    expect(broken).toEqual([]);
  });
});
