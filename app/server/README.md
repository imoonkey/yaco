# yaco-app

**The YACO web server and the browser IDE it serves** — a single-user,
file-backed workspace for running coding agents on your own machine. One Node
process serves the built React UI, the HTTP API, the WebSocket terminals and the
SSE file/git/session watchers on a single port. There is no database: state is
files under `~/.yaco` and the repos you point it at.

This is layer 3 of [YACO](https://github.com/imoonkey/yaco). YACO is an
orchestration layer, not an agent — it never talks to a model. It starts,
tracks, and attaches to the agent CLIs you already have.

## It requires `yaco-cli`

The app does not own agent sessions. Session and task **mutations** shell out to
the installed `yaco` binary (`yaco agent …`, `yaco task …`), and `yaco-cli` is
what carries the workflow skills. Install both, then run the configure step:

```bash
npm install -g yaco-cli yaco-app
yaco install
```

The Node of a Linux distribution is often older than 24.15.

npm 12 runs no install script without permission. With it on Linux, use
`npm install -g --allow-scripts=node-pty yaco-cli yaco-app`; else the app does not start.

`yaco install` merges the provider hooks into `~/.claude` and `~/.codex`, writes
the agent wrapper script, links the skills, and finishes with `yaco doctor`.
Re-run it after every upgrade.

The WhatsApp channel needs one more package, with a Chrome of 626 MB. An update of the app keeps it:

```bash
npm install -g --allow-scripts=puppeteer whatsapp-web.js@1
```

## Prerequisites

Linux or macOS, with:

- **Node.js ≥ 24.15** and npm.
- **tmux** — every terminal in the app is a tmux session.
- **git**.
- **[Claude Code](https://claude.com/claude-code) (`claude`) or
  [Codex](https://developers.openai.com/codex/cli) (`codex`) on your `PATH`** —
  one is enough. YACO ships no agent; no session can run without one.
- Linux only: `make`, `python3`, and a C/C++ compiler
  (`sudo apt install make python3 build-essential`) — this package depends on
  `node-pty`, which compiles from source on Linux.
- Optional: **ripgrep** (`rg`) — cross-file text search returns 503 without it.

## Run it

```bash
yaco-app
```

Open <http://localhost:3001> and add your repo as a project. The server listens
on all interfaces, so the same URL works from another machine on your LAN or
tailnet. There is no login: whoever reaches the port has a shell on this computer.
Voice input and push notifications on another device need HTTPS, for example
`tailscale serve --bg 3001`. Behind such a proxy, set `YACO_LISTEN_ADDRESS=127.0.0.1` (below). A name other than `localhost` or `*.local` gets 403 until it is in
`YACO_ALLOWED_HOSTNAMES` (below).

## What you get

A deliberately *simple* IDE — editor, file explorer, cross-file search, git and
diff views, terminals — plus the parts a plain IDE doesn't have:

- **Sessions that outlive the browser.** Every terminal is a tmux session. Close
  the tab, restart the server, reattach later — from the app or a plain terminal.
- **The agent tree, and it tells you when it's your turn.** Parent and child
  sessions rendered as the tree they are; a session that finished or is waiting
  on your reply reaches the notification panel, the session badge, and your
  browser's notifications.
- **The task graph under `.yaco/plan/`, rendered live.** Worksets, `depends` edges,
  per-task state, and a Gantt view — refreshed over SSE as the files change.
- **Git worktree isolation.** Switch the whole workspace between `main` and any
  `task/<slug>` checkout.
- **The whole workspace on your phone**, over your own network: touch layout, a
  terminal key bar, voice input.
- **Voice input built for prompting.** Record, transcribe, optionally format the
  rambling into clean prose, then insert into the editor or paste straight into
  an agent's terminal.

## Configuration

At `localhost`, all of this runs with no configuration except the AI text helpers.

| Variable | What it gates |
|---|---|
| `GROQ_API_KEY` | Groq voice transcription, transcript auto-formatting, and markdown inline suggestions. Absent, each of those reports itself unavailable. |
| `WORKFLOW_PORT` | HTTP + WebSocket port. Default `3001`. |
| `YACO_LISTEN_ADDRESS` | The one IP address to listen on. Default: all interfaces. Set `127.0.0.1` when only this computer or a proxy on it (`tailscale serve`, nginx, Caddy) opens the app. |
| `YACO_HOME` | Runtime state root — projects, sessions, UI state. Default `~/.yaco`. |
| `YACO_ALLOWED_HOSTNAMES` | Extra hostnames that the server answers to and whose pages it trusts, comma-separated. A leading dot covers subdomains (`.example.ts.net`). Loopback, `.local`, and private IPv4 are already trusted. |
| `WORKFLOW_CORS_ORIGINS` | Comma-separated exact origins. When set it replaces the allowlist of origins entirely. |
| `CODEX_HOME` | Where to find the Codex CLI's OAuth file for Codex transcription. Default `~/.codex`. |

Voice transcription needs either a signed-in Codex CLI or `GROQ_API_KEY`;
formatting and inline suggestions need `GROQ_API_KEY`. Model selection has its
own overrides — `GROQ_TRANSCRIPTION_MODEL`, `VOICE_FORMATTER_MODELS`,
`AUTOCOMPLETE_MODELS`, `VOICE_TTS_VOICE` — all optional. `YACO_PATH` names the `yaco`
that the app runs, in place of the first one on `PATH`.

Set these in the server's environment, or in `~/.yaco/.env` (`$YACO_HOME/.env`). A `.env`
in the directory you start `yaco-app` from is not read, because it can belong to a
repository of somebody else.

Inline suggestions are markdown-only and **off by default**: nothing leaves the
machine until you turn them on.

## More

- Repository, and the rest of the stack:
  [github.com/imoonkey/yaco](https://github.com/imoonkey/yaco)
- Screenshot tour:
  [doc/main/app/tour.md](https://github.com/imoonkey/yaco/blob/main/doc/main/app/tour.md)
- Architecture and subsystem docs:
  [doc/main/README.md](https://github.com/imoonkey/yaco/blob/main/doc/main/README.md)
- How this package is built and published:
  [doc/main/app/packaging.md](https://github.com/imoonkey/yaco/blob/main/doc/main/app/packaging.md)

## License

MIT — see
[LICENSE](https://github.com/imoonkey/yaco/blob/main/LICENSE).
