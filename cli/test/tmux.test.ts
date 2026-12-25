import { paneTarget } from "../src/lib/core/agent/tmux-escape.ts";
import { describe, it, expect } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { detectDarkMode, isTmuxAvailable, pasteChunks, resolveAgentPidFromProcesses } from "../src/lib/core/agent/tmux.ts";

const src = readFileSync(join(__dirname, "..", "src", "lib", "core", "agent", "tmux.ts"), "utf-8");

describe("isTmuxAvailable", () => {
  it("needs no `which` command on PATH", () => {
    const bin = mkdtempSync(join(tmpdir(), "yaco-tmux-path-"));
    const path = process.env["PATH"];
    process.env["PATH"] = bin;
    try {
      expect(isTmuxAvailable()).toBe(false);
      writeFileSync(join(bin, "tmux"), "#!/bin/sh\n");
      chmodSync(join(bin, "tmux"), 0o755);
      expect(isTmuxAvailable()).toBe(true);
    } finally {
      process.env["PATH"] = path;
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe("tmux exact-match safety", () => {
  it("names one session exactly, and one pane of it", () => {
    expect(paneTarget("foo")).toBe("=foo:");
    expect(paneTarget("foo", "%5")).toBe("=foo:.%5");
  });

  it("gives each command the target of the agent", () => {
    const targets = [...src.matchAll(/(?<!read -r) -t ([^\s`]+)|"-t", ([^\],]+)/g)].map(([, shell, argv]) => shell ?? argv);
    expect(targets.length).toBeGreaterThan(10);
    const allowed = ["${quotedTarget(handle)}", "${quotedTarget(oldHandle)}", "agentTarget(handle)", "keyTarget(handle)", "paneTarget(handle", "target", "window", '"$target"'];
    expect(targets.filter((target) => !allowed.includes(target!))).toEqual([]);
  });

  it("pastes the text in bracketed chunks before submitting Enter", () => {
    expect(src).toContain('["load-buffer", "-b", bufferName, "-", ";", ...captureArgs(handle)]');
    expect(src).toContain('execTmux(["paste-buffer", "-d", "-p", "-t", keyTarget(handle), "-b", bufferName]);');
    expect(src).toContain('execTmux(["send-keys", "-t", keyTarget(handle), "Enter"]);');
  });
});

describe("Codex OSC color response handling", () => {
  it("responds to observed OSC color queries instead of blind timed sends", () => {
    expect(src).toContain('execTmux(["pipe-pane", "-o", "-t", target, `bash -lc ${shellEscape(script)}`]);');
    expect(src).toContain('query10=$');
    expect(src).toContain('query11=$');
    expect(src).toContain('tmux send-keys -t "$target" -H $hex');
    expect(src).not.toContain("OSC_COLOR_RESPONSE_DELAYS");
  });

  it("keeps listening through the startup window after the first color query", () => {
    expect(src).toContain("while (( SECONDS < deadline )); do");
    expect(src).toContain("      buf=''");
    expect(src).not.toContain("      exit 0");
  });

  it("uses the app editor light background for startup replies", () => {
    expect(src).toContain('"fdfd/f6f6/e3e3"');
    expect(src).not.toContain('"eeee/e8e8/d5d5"');
  });
});

describe("terminal appearance detection", () => {
  const noThemeCommand = () => null;

  it("honors explicit multmux dark theme override", () => {
    expect(detectDarkMode({ MULTMUX_THEME: "dark" }, "linux", noThemeCommand)).toBe(true);
  });

  it("honors explicit multmux light theme override before platform probes", () => {
    const runCommand = () => "'prefer-dark'";
    expect(detectDarkMode({ MULTMUX_THEME: "light" }, "linux", runCommand)).toBe(false);
  });

  it("detects GNOME dark color-scheme on Linux", () => {
    const runCommand = (cmd: string) => cmd.includes("color-scheme") ? "'prefer-dark'" : null;
    expect(detectDarkMode({}, "linux", runCommand)).toBe(true);
  });

  it("detects KDE dark color scheme on Linux", () => {
    const runCommand = (cmd: string) => cmd.includes("kreadconfig6") ? "BreezeDark" : null;
    expect(detectDarkMode({}, "linux", runCommand)).toBe(true);
  });

  it("detects macOS dark appearance", () => {
    const runCommand = (cmd: string) => cmd.includes("AppleInterfaceStyle") ? "Dark" : null;
    expect(detectDarkMode({}, "darwin", runCommand)).toBe(true);
  });

  it("falls back to light when no theme can be detected", () => {
    expect(detectDarkMode({}, "linux", noThemeCommand)).toBe(false);
  });
});

describe("resolveAgentPidFromProcesses", () => {
  it("returns the matching direct child agent", () => {
    const pid = resolveAgentPidFromProcesses(
      [
        { pid: 10, ppid: 1, command: "bash" },
        { pid: 11, ppid: 10, command: "claude" },
      ],
      10,
      "claude",
    );

    expect(pid).toBe(11);
  });

  it("finds the preferred agent deeper in the descendant tree", () => {
    const pid = resolveAgentPidFromProcesses(
      [
        { pid: 20, ppid: 1, command: "bash" },
        { pid: 21, ppid: 20, command: "env" },
        { pid: 22, ppid: 21, command: "sh" },
        { pid: 23, ppid: 22, command: "codex" },
      ],
      20,
      "codex",
    );

    expect(pid).toBe(23);
  });

  it("prefers a known agent process when helpers are also present", () => {
    const pid = resolveAgentPidFromProcesses(
      [
        { pid: 30, ppid: 1, command: "bash" },
        { pid: 31, ppid: 30, command: "env" },
        { pid: 32, ppid: 31, command: "gh" },
        { pid: 33, ppid: 31, command: "claude" },
        { pid: 34, ppid: 33, command: "caffeinate" },
      ],
      30,
      "claude",
    );

    expect(pid).toBe(33);
  });

  it("falls back to the first descendant when no known agent name is found", () => {
    const pid = resolveAgentPidFromProcesses(
      [
        { pid: 40, ppid: 1, command: "bash" },
        { pid: 41, ppid: 40, command: "env" },
        { pid: 42, ppid: 41, command: "custom-runner" },
      ],
      40,
    );

    expect(pid).toBe(41);
  });

  it("returns null when a preferred command is requested but not present yet", () => {
    const pid = resolveAgentPidFromProcesses(
      [
        { pid: 45, ppid: 1, command: "bash" },
        { pid: 46, ppid: 45, command: "env" },
      ],
      45,
      "codex",
    );

    expect(pid).toBeNull();
  });

  it("returns null when the pane has no descendants", () => {
    const pid = resolveAgentPidFromProcesses(
      [{ pid: 50, ppid: 1, command: "bash" }],
      50,
      "claude",
    );

    expect(pid).toBeNull();
  });
});

describe("pasteChunks", () => {
  it("keeps a short single line as one paste", () => {
    expect(pasteChunks("/compact")).toEqual(["/compact"]);
  });

  it("pastes each line separately so no paste folds into a [Pasted text] block", () => {
    expect(pasteChunks("/compact Keep:\na\nb\n")).toEqual(["/compact Keep:\n", "a\n", "b\n"]);
  });

  it("splits a long line into pieces of at most 500 characters and loses nothing", () => {
    const text = `/compact Keep: ${"x".repeat(1200)}\n${"é😀".repeat(400)}`;
    const chunks = pasteChunks(text);
    expect(chunks.join("")).toBe(text);
    for (const chunk of chunks) expect(Array.from(chunk).length).toBeLessThanOrEqual(500);
    expect(chunks[0]!.startsWith("/compact Keep: ")).toBe(true);
    // A split never cuts a surrogate pair.
    for (const chunk of chunks) expect(chunk).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
  });

  it("returns no paste for empty text", () => {
    expect(pasteChunks("")).toEqual([]);
  });
});
