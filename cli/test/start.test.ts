import { describe, it, expect } from "vitest";
import { resolveStartHandle } from "../src/commands/agent/start.ts";
import { extractResume, stripResume } from "../src/lib/core/agent/providers/args.ts";
import { claudeProvider } from "../src/lib/core/agent/providers/claude.ts";

describe("extractResume", () => {
  it("extracts --resume <id>", () => {
    expect(extractResume(["--resume", "51ca4415"])).toBe("51ca4415");
  });

  it("extracts --resume=<id>", () => {
    expect(extractResume(["--resume=51ca4415"])).toBe("51ca4415");
  });

  it("extracts --resume with other flags", () => {
    expect(extractResume(["-n", "auth-fix", "--resume", "abc123"])).toBe("abc123");
  });

  it("returns undefined when no --resume", () => {
    expect(extractResume(["-n", "worker", "Fix tests"])).toBeUndefined();
  });

  it("returns undefined for bare --resume without value", () => {
    expect(extractResume(["--resume"])).toBeUndefined();
  });

  // G7: positional resume support
  it("extracts positional resume <id> at args[0]", () => {
    expect(extractResume(["resume", "51ca4415"])).toBe("51ca4415");
  });

  it("does not match resume without an id value", () => {
    expect(extractResume(["resume"])).toBeUndefined();
  });

  it("does not match resume with a flag as value", () => {
    expect(extractResume(["resume", "--name"])).toBeUndefined();
  });

  it("does not take the value of a flag for the subcommand", () => {
    expect(extractResume(["--profile", "resume", "worker"], ["--profile"])).toBeUndefined();
    expect(extractResume(["--name", "resume", "worker", "more"])).toBeUndefined();
  });

  it("looks only behind the name when the flags of the provider are not known", () => {
    expect(claudeProvider.command.normalizeResumeArgs(["--agent", "resume", "fix my CV"])).toEqual(["--agent", "resume", "fix my CV"]);
    expect(claudeProvider.command.normalizeResumeArgs(["--verbose", "resume", "the work"])).toEqual(["--verbose", "resume", "the work"]);
    expect(claudeProvider.command.normalizeResumeArgs(["--name=w", "resume", "abc123"])).toEqual(["--resume", "abc123", "--name=w"]);
  });

  it("finds a positional resume behind flags", () => {
    expect(extractResume(["--name", "worker", "resume", "abc123"])).toBe("abc123");
    expect(extractResume(["-n", "worker", "--yolo", "-m", "gpt", "resume", "abc123", "go on"], ["-m"])).toBe("abc123");
  });

  it("prefers flag form over positional", () => {
    expect(extractResume(["--resume", "flag-id", "resume", "pos-id"])).toBe("flag-id");
  });
});

describe("stripResume", () => {
  it("removes --resume <id>", () => {
    expect(stripResume(["--resume", "abc", "-n", "fix"])).toEqual(["-n", "fix"]);
  });

  it("removes --resume=<id>", () => {
    expect(stripResume(["--resume=abc", "-n", "fix"])).toEqual(["-n", "fix"]);
  });

  it("preserves args when no --resume", () => {
    expect(stripResume(["-n", "fix", "prompt"])).toEqual(["-n", "fix", "prompt"]);
  });

  // G7: positional resume strip
  it("removes positional resume <id> at start of args", () => {
    expect(stripResume(["resume", "abc123", "--name", "fix"])).toEqual(["--name", "fix"]);
  });

  it("removes a positional resume behind flags", () => {
    expect(stripResume(["--name", "worker", "-m", "gpt", "resume", "abc123", "go on"], ["-m"])).toEqual(["--name", "worker", "-m", "gpt", "go on"]);
  });

  it("preserves args when resume is not first positional", () => {
    expect(stripResume(["prompt", "resume", "abc"])).toEqual(["prompt", "resume", "abc"]);
  });
});

describe("resolveStartHandle", () => {
  it("generates fun default name when no explicit name given", () => {
    const handle = resolveStartHandle("claude", [], [], () => false);
    expect(handle).toMatch(/^claude-[a-z]+-[a-z]+-[a-z]+-[0-9a-f]{6}$/);
  });

  it("rejects invalid explicit handles before any tmux or state work begins", () => {
    expect(() => resolveStartHandle("claude", ["--name", "bad/name"], [], () => false))
      .toThrow('Invalid session name: "bad/name"');
  });

  it("resolves collisions for explicit handles", () => {
    const handle = resolveStartHandle("claude", ["--name", "worker"], ["worker"], () => false);
    expect(handle).toBe("worker-2");
  });
});
