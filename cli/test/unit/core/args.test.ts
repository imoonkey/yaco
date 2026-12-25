import { describe, it, expect } from "vitest";
import { flagValue, parseArgs } from "../../../src/lib/core/args.ts";

describe("parseArgs", () => {
  it("returns empty shape for empty input", () => {
    expect(parseArgs([])).toEqual({ positional: [], flags: {} });
  });

  it("collects positionals in order", () => {
    const r = parseArgs(["agent", "start", "claude"]);
    expect(r.positional).toEqual(["agent", "start", "claude"]);
    expect(r.flags).toEqual({});
  });

  it("captures --flag value pairs", () => {
    const r = parseArgs(["--name", "designer"]);
    expect(r.flags).toEqual({ name: "designer" });
    expect(r.positional).toEqual([]);
  });

  it("captures --flag=value form", () => {
    const r = parseArgs(["--key=val", "--lines=20"]);
    expect(r.flags).toEqual({ key: "val", lines: "20" });
  });

  it("treats bare --flag as boolean true", () => {
    const r = parseArgs(["--all", "--json"]);
    expect(r.flags).toEqual({ all: true, json: true });
  });

  it("treats --flag followed by another flag as boolean", () => {
    const r = parseArgs(["--wait", "--json"]);
    expect(r.flags).toEqual({ wait: true, json: true });
  });

  it("never takes the word after --json as its value", () => {
    expect(parseArgs(["--json", "task", "list"])).toMatchObject({ positional: ["task", "list"], flags: { json: true } });
  });

  it("treats single-dash tokens as boolean flags", () => {
    const r = parseArgs(["-h"]);
    expect(r.flags).toEqual({ h: true });
  });

  it("does not read what follows --", () => {
    expect(parseArgs(["start", "--", "--inner-flag", "value"])).toEqual({ positional: ["start"], flags: {} });
  });

  it("interleaves positionals and flags", () => {
    const r = parseArgs(["agent", "start", "claude", "--name", "x", "fix"]);
    expect(r.positional).toEqual(["agent", "start", "claude", "fix"]);
    expect(r.flags).toEqual({ name: "x" });
  });
});

describe("flagValue", () => {
  it("reads both forms, and gives the index of the last part", () => {
    expect(flagValue(["x", "--cwd", "a"], 1, "--cwd")).toEqual({ value: "a", last: 2 });
    expect(flagValue(["x", "--cwd=a=b", "c"], 1, "--cwd")).toEqual({ value: "a=b", last: 1 });
    expect(flagValue(["--cwdx", "a"], 0, "--cwd")).toBeNull();
  });

  it("refuses a flag without a value", () => {
    for (const argv of [["--cwd"], ["--cwd="], ["--cwd", ""]]) {
      expect(() => flagValue(argv, 0, "--cwd")).toThrow("--cwd requires a value");
    }
  });
});
