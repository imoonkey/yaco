#!/usr/bin/env node
/** The `yaco-app` executable. No static import: on an old Node, or without the compiled part of
 * node-pty, the bundle fails while it loads, with an error that does not say what to do. */
const MINIMUM_NODE = "24.15";

const HELP = `yaco-app: the YACO web server and the browser IDE

Usage:
  yaco-app             start it, then open http://localhost:3001
  yaco-app --version
  yaco-app --help

Settings, in the environment or in a .env file in the folder where you start it:
  WORKFLOW_PORT            the port (default 3001)
  YACO_LISTEN_ADDRESS      the one address to listen on (default: all interfaces)
  YACO_ALLOWED_HOSTNAMES   the names, such as my-desktop.example.ts.net, at which it answers
  GROQ_API_KEY             voice transcription and text help

All settings: https://github.com/imoonkey/yaco/blob/main/app/server/README.md#configuration
`;

function stop(message, code) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

const [major, minor] = process.versions.node.split(".").map(Number);
const [minMajor, minMinor] = MINIMUM_NODE.split(".").map(Number);
if (major < minMajor || (major === minMajor && minor < minMinor)) {
  stop(`yaco-app requires Node >=${MINIMUM_NODE}, found ${process.versions.node}`, 3);
}

const [arg] = process.argv.slice(2);
if (arg === "--help" || arg === "-h") {
  process.stdout.write(HELP);
} else if (arg === "--version") {
  const { readFileSync } = await import("node:fs");
  process.stdout.write(`${JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8")).version}\n`);
} else if (arg !== undefined) {
  stop(`yaco-app: unknown argument ${arg}\n\n${HELP}`, 2);
} else {
  try {
    await import("../dist/yaco-app.mjs");
  } catch (err) {
    if (!String(err?.message).includes("pty.node")) throw err;
    stop(
      `yaco-app cannot start: its terminal part (node-pty) is not compiled.
npm 12 compiles it only with your permission. Install again with it:
  npm install -g --allow-scripts=node-pty yaco-cli yaco-app
On Linux this needs make, python3 and a C/C++ compiler.`,
      3,
    );
  }
}
