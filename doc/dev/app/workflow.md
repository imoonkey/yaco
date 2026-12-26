# Workflow System — Dev Guide

## Prerequisites

- Node.js 24.15 or later
- tmux (for Claude/Codex terminal attach)
- yaco (the unified CLI; the `yaco agent` surface drives Claude/Codex session management — see `cli/`)

### WhatsApp channel (not in the install)

`whatsapp-web.js` is an optional peer of `app/server`: npm does not install it, and the lockfile
has no version of it. Its puppeteer brings a Chrome of 626 MB. To add it to a clone, run this in its root:

```bash
npm install --prefix app --no-save --install-strategy=shallow whatsapp-web.js@1
npx --prefix app/node_modules/whatsapp-web.js puppeteer browsers install chrome
```

- It goes to `app/node_modules`, because an `npm install` in the root, which `tools/install.sh` also
  runs, removes each package that the lockfile does not have.
- `shallow` keeps its dependencies inside its own folder, so that they do not hide those of the app.
- The second line is for npm 12, which does not run the install script of puppeteer. To use a Chrome
  that you have, set `PUPPETEER_EXECUTABLE_PATH` for the server in place of it.
- A server that runs finds the package at the next **Start QR login**, with no restart.

The typecheck uses `src/lib/whatsapp/whatsapp-web.d.ts`, not the types of the package. Extend it when
the channel uses more of the package.

## Project Structure

```
app/
├── server/       # Hono backend (Node.js)
│   └── src/
│       ├── index.ts         # Entry: @hono/node-server + ws WebSocket
│       ├── lib/             # Core modules (terminal, agent, watchers, notify)
│       └── routes/          # API route handlers
└── ui/           # React frontend (Vite)
    └── src/
        ├── App.tsx
        ├── hooks/       # State and data hooks
        ├── workspace/   # Extracted workspace modules
        ├── components/  # Leaf UI components
        └── lib/         # Utilities (theme, diff, clipboard)

doc/main/app/       # App SOTA docs
doc/dev/app/        # App workflow docs
doc/progress/app.md # Imported app history
```

## Running

```bash
# Restart the long-running services (server + Vite + build watcher) and tail
# their logs. The server runs as a systemd/launchd service, NOT inside tmux —
# see Long-running services below for why.
npm run dev

# Service control (all wrap app/scripts/services.sh, cross-platform):
npm run restart       # restart all services
npm run stop          # stop all (free :3001 / :5173)
npm run status        # status of all
npm run logs          # tail all

# Foreground (no service manager — quick local debugging):
npm run dev:local     # server + UI concurrent in the terminal
npm run dev:server    # Backend on :3001 (tsx watch)
npm run dev:ui        # Frontend on :5173 (proxies /api + /ws to :3001)

# Build UI and run the backend as the single-origin app entrypoint on :3001
npm run start:app
```

## Install / Update

Use the monorepo root installer:

```bash
tools/install.sh            # full install/update
tools/install.sh --cli-only # skip the workspace-root npm install; update CLI/config only
yaco doctor                 # validate local install
```

The installer resolves paths from its own location, builds and installs the
`yaco` CLI from `cli/`, then runs `yaco install`: it writes
`${YACO_HOME}/agent-wrapper.sh`, merges yaco-owned entries into
`~/.claude/settings.json` + `~/.codex/hooks.json`, links each packaged skill into
`~/.claude/skills`, and adds this repo to `${YACO_HOME:-~/.yaco}/projects.json`.
The app server also uses the installed binary, the first `yaco` on `PATH` that is
not a workspace shim, for all agent/task CLI calls, even when started by npm
scripts, so live Claude/Codex behavior only changes after
`tools/install.sh` rebuilds that binary and the service is restarted.

> ⚠️ Foreground `npm run dev:server` uses `tsx watch`, which only reliably reloads on changes to the entry file (`app/server/src/index.ts`). On older Linux kernels it sometimes misses changes to imported modules — symptom is "I edited a server file, behavior unchanged". When in doubt, restart the foreground command.

The backend starts runtime watchers only after `:3001` is successfully bound. If two foreground `tsx watch src/index.ts` parents are accidentally running, the child that loses the port race exits before installing the project file watchers; the active server keeps the `${YACO_HOME:-~/.yaco}/sessions` watcher responsible for immediate session-list refreshes after agent `/exit`.

`npm run start:app` is the intended local shape for installed/mobile use: it builds the UI into `app/server/ui` and has the Hono server serve the app shell, API, WebSocket terminal, and SSE notifications from one origin.

## Long-running services (systemd / launchd + Tailscale)

Both desktop (Linux) and laptop (macOS) run YACO as long-running OS-managed services, kept alive across reboots. The backend uses `npm start`, not `tsx watch`, so an OOM or other backend exit reaches the service manager and triggers `Restart=on-failure`/`KeepAlive`. Use the foreground commands above when server hot reload is needed.

Three services, defined once in the `SERVICES` table at the top of `app/scripts/services.sh` — unit names, plist labels, log paths, and autostart all derive from it, so that table is the only place to add, rename, or demote one:

| Service | Runs | Purpose | Autostart |
|---|---|---|---|
| `yaco-server` | `npm start` in `app/server` | Hono API + WS on `:3001`, and serves `app/server/ui` | yes |
| `yaco-ui-build` | `npm run build:watch` in `app/ui` | `vite build --watch` — keeps `app/server/ui` tracking source. The variables in the script limit the threads and the free memory that Rolldown keeps: 0.8 GB resident in place of 1.3 | yes |
| `yaco-ui` | `npm run dev` in `app/ui` | Vite dev on `:5173` (HMR) | **no — on demand** |

**Vite dev is on demand.** Nothing in the normal path touches it: `/` serves the
built UI from `yaco-server`, and `yaco-ui-build` is what keeps it current. It is needed
only while actively editing UI code and wanting HMR at `:8741`. Left enabled it is
a resident Node process around the clock — one instance here accumulated 400 MB RSS
and 384 MB of swap over 16 idle days, on a box that shares memory with agent fleets.
`install` generates its unit but neither enables nor starts it:

```bash
systemctl --user start yaco-ui     # Linux — start it for an HMR session
systemctl --user stop  yaco-ui     # and stop it when done
launchctl bootstrap gui/$UID ~/Library/LaunchAgents/com.yaco.ui.plist   # macOS
```

`services.sh start|stop|restart|enable|disable` act on **all** three, Vite included.
Only `install` obeys the autostart column, so run `install` and not `enable`.

**No cgroup memory bounds — deliberately.** A unit grinding against its own
`MemoryHigh` raises memory *pressure* on the whole user slice, and Ubuntu desktops
ship `systemd-oomd` with `ManagedOOMMemoryPressure=kill` on `user@.service` (50% for
20s). oomd answers slice pressure by killing the slice's **largest** cgroup — which is
the `yaco-tmux-server.scope` hosting every agent session, never the small unit that
caused it. The scope is additionally
founded with `ManagedOOMPreference=avoid` (see `cli/src/lib/core/agent/tmux-escape.ts`),
so under genuine memory shortage it is the last candidate, not the first. It also has
`OOMPolicy=continue`: when the kernel OOM killer takes one process in the scope, systemd
leaves the other sessions running. The default (`stop`) stops the whole scope.

The runaway guard for the JS heap is V8's own `--max-old-space-size=1536` in
`app/server/package.json`: it exits with a clean OOM trace, pressures nothing, and
`Restart=on-failure` brings the service back.

A crash stays in the journal of the service, and the page reconnects without a notice:

```bash
journalctl --user -u yaco-server --since -1d -g 'FATAL ERROR|Failed with result'
systemctl --user show yaco-server -p NRestarts       # restarts after a crash, since the last start by hand
```

```bash
# who is under pressure, and what oomd would kill (largest cgroup in the slice)
CG=/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice
for u in $CG/*; do printf '%-32s %6dM  %s\n' "$(basename $u)" $(( $(cat $u/memory.current)/1048576 )) "$(head -1 $u/memory.pressure)"; done
journalctl --user -g 'systemd-oomd' --since -1d      # the kill record names the victim and its pressure
```

| Platform | Manager | Unit/Plist location |
|---|---|---|
| Linux (desktop) | systemd user units | `~/.config/systemd/user/yaco-{server,ui,ui-build}.service` |
| macOS (laptop) | launchd LaunchAgents | `~/Library/LaunchAgents/com.yaco.{server,ui,ui-build}.plist` |

All are wrapped by `app/scripts/services.sh` (auto-detects OS):

```bash
app/scripts/services.sh install   # one-time: generate units/plists, enable+start the autostart ones, set the tailnet mapping
app/scripts/services.sh           # status (default)
app/scripts/services.sh start     # start all
app/scripts/services.sh stop      # stop all (free :3001 / :5173 for foreground npm run dev)
app/scripts/services.sh restart
app/scripts/services.sh logs      # journalctl (Linux) or tail Library/Logs/*.log (macOS)
app/scripts/services.sh enable    # autostart at boot/login
app/scripts/services.sh disable
```

Boot-time autostart on Linux additionally needs `loginctl enable-linger <user>` so user services run before login. macOS LaunchAgents launch automatically at login (no equivalent flag needed).

### Tailnet mapping — `/` serves the built bundle

`install` sets this (idempotent, persists across reboots); on Linux it first needs `sudo tailscale set --operator=$USER` so serve is manageable without sudo.

| URL | → | Serves |
|---|---|---|
| `https://<host>.tailnet-example.ts.net/` | `:3001` | The built UI (`app/server/ui`), via the Hono server |
| `https://<host>.tailnet-example.ts.net:8741` | `:5173` | Vite dev — HMR intact over the tailnet. 502s unless `yaco-ui` is started (on demand, above) |

**Why `/` is not Vite.** These machines are reached over the tailnet at ~110 ms RTT, and Vite dev's unbundled module graph pays that per waterfall level. Measured from the laptop against desktop, real Chrome, cold cache: Vite dev **208 requests / 2.4 MB / 2.5 s** to first paint, against **31 requests / 643 KB / 1.0 s** for the built bundle.

Two consequences, both pointing the same way — **use `:8741` while iterating on UI code**:

- `/` has no HMR and no live reload. A rebuild needs a browser refresh; plain `Cmd+R` suffices, because `index.html` is served `no-cache` and every asset it names is content-hashed and `immutable` (a hard refresh is never needed).
- Vite empties `../server/ui` on each watch rebuild, so for ~6 s per UI source change (~1 s build + ~5 s brotli over 170 files) `/` can 404 or serve uncompressed assets.

Vite keeps host validation on. It accepts the names in `YACO_ALLOWED_HOSTNAMES` ([below](#reaching-the-app-under-a-lan-or-tailnet-name)).

Confirm the mapping after any service reinstall or Tailscale reset:

```bash
tailscale serve status
curl -sk https://desktop.tailnet-example.ts.net/      | grep '/assets/index-'  # built bundle
curl -sk https://desktop.tailnet-example.ts.net:8741/ | grep '/@vite/client'   # Vite dev HTML
```

The dev config also wires two remote-access perf knobs (dev-only — `apply: 'serve'`):

- **`compression` middleware** on `server.middlewares` gzips TS/TSX/CSS responses (threshold 512 B). A custom `filter` short-circuits `text/event-stream` so proxied SSE (`/api/notifications/stream`) is never buffered — keeping live UI refresh signals (filetree, sessions, tasks) flowing per-event. HMR uses WebSocket and is untouched.
- **`server.warmup.clientFiles`** pre-transforms `main.tsx`, `App.tsx`, and `workspace/WorkspaceScreen.tsx` at server start to eliminate first-hit transform latency on cold load.

When iterating in the foreground, stop the services first to free the ports, then use `npm run dev:local`:

```bash
npm run stop       # app/scripts/services.sh stop
npm run dev:local
# ... when done:
npm run restart    # app/scripts/services.sh restart
```

> **Run the server as a service, never inside tmux.** The server spawns agent
> tmux sessions with `tmux new-session` (no `-L`), which inherit the spawner’s
> `$TMUX` and land on whatever socket the server lives on. If the server itself
> runs inside a tmux session it shares that tmux server’s fate — a `tmux
> kill-server` (or that session dying) then takes down every agent with it. Run
> it as a systemd/launchd service (no `$TMUX`) so agents land on the default
> socket: terminal-accessible and decoupled from server restarts.

## Configuration

| Env Var | Default | Description |
|---------|---------|-------------|
| `WORKFLOW_PORT` | `3001` | Server port |
| `YACO_LISTEN_ADDRESS` | unset (all interfaces) | IP address to listen on. The Vite dev server uses the same one, from its environment or from `app/server/.env`, but `127.0.0.1` when it is unset; `0.0.0.0` opens it to the network. Recommended with Tailscale serve: `127.0.0.1` |
| `WORKFLOW_CORS_ORIGINS` | unset | Comma-separated allowed origins. When unset, allows localhost, `.local`, private-LAN origins, and `YACO_ALLOWED_HOSTNAMES` |
| `YACO_ALLOWED_HOSTNAMES` | unset | Comma-separated hostnames to trust beyond the above. A leading dot allows the subdomains of a domain (`.example.ts.net`), not the domain itself |

### Push notifications

The bell can send a notification to a device on which the app is closed. It needs
HTTPS (Tailscale serve, above; `localhost` also works) and outbound internet for the
server. No configuration: the server makes its keys at the first use.

**iPhone or iPad (iOS 16.4 or later).** iOS gives push only to an app on the Home Screen:

1. Open the HTTPS address of the app in Safari. Share → **Add to Home Screen**.
2. Open the app from the new icon ("YACO"), not from Safari.
3. Tap the bell. iOS can ask for permission now or at the next tap: allow it. Then tap
   **Off** next to "Push notifications".
4. The switch says **On**. Close the app, and let a session that you started finish a
   task: the notification comes after approximately 7 seconds. A tap opens that session.
   (A session that an agent started sends no "finished" notification, unless you pin it.)

**Android and desktop.** Open the HTTPS address in the browser and do step 3. Installing
the app is optional.

If it does not work:

- *"Add YACO to the Home Screen first"* — the page is in Safari, not in the app of step 1.
- *"Blocked"* — allow it in Settings → Notifications → YACO (iOS), or in the site
  settings of the browser.
- *"origin not allowed"* or *"host not allowed"* — add the host name to `YACO_ALLOWED_HOSTNAMES` (below).
- **On**, but nothing comes — look for `[web-push]` in the server log. A device that
  has the app open shows the toast in place of the push. Check also the Focus mode of
  the device.
- The app was removed from the Home Screen, or the site data was deleted — turn push on
  again. The server removes the old subscription at the next push.

What goes through the push service of the vendor: [Web Push → Privacy](../../main/app/ui/notifications.md#web-push).

### Reaching the app under a LAN or tailnet name

No hostname is compiled in — a bare `http://desktop/` or `https://desktop.example.ts.net/`
is rejected until you name it. Both processes read `YACO_ALLOWED_HOSTNAMES` with the same
syntax, but each has its own source for it:

- **API server** (`yaco-server`) — add `YACO_ALLOWED_HOSTNAMES=desktop,.example.ts.net`
  to `app/server/.env` (loaded by `src/lib/env.ts`, the same file as `GROQ_API_KEY`).
  This is the backend's only source; nothing puts it in the service environment, where
  it would outrank `.env` permanently (`dotenv` leaves a key alone once it is present).
  Without it each request gets 403 with a text that names the variable.
- **Vite dev server** (`yaco-ui`) — `vite.config.ts` reads this variable only
  from `process.env`, so this one has to come from the service environment. Export it and
  regenerate the definitions rather than hand-editing them; the generated unit and plist
  are overwritten on every `services.sh install`, which bakes the value into the `ui`
  service alone:

  ```bash
  export YACO_ALLOWED_HOSTNAMES=desktop,.example.ts.net
  bash app/scripts/services.sh install
  bash app/scripts/services.sh restart
  ```

  `install` refuses a value that is not a hostname list. Only the dev server needs any of
  this — a built UI is served by the API server.

An entry with a leading dot needs a domain after it; a bare `.` is ignored with a
warning, because it would otherwise match any hostname carrying the DNS root dot. The two
processes differ in exactly one place: the API server reads a leading-dot entry as "names
under this domain" and rejects the bare domain, while Vite also accepts the bare domain.
Name the actual host if you serve one.

## Build

```bash
npm run build    # Produces app/server/ui/ (+ .br/.gz siblings)
```

The dependencies of the first page are in one chunk `vendor-<hash>.js`, the app code in
`index-<hash>.js`. An app change gives only the second a new name.

After a build, the backend can serve the built UI directly at `http://localhost:3001/`.

**The build output lives under `app/server`, not `app/ui`.** `build.outDir` is
`../server/ui`, because the server resolves the UI from its own package root and
that one path has to be right both in a checkout and inside the published
`yaco-app` -> See: [doc/main/app/packaging.md](../../main/app/packaging.md#the-package-root).

`ui/package.json`'s build script is `tsc -b && vite build`. Compression is a `closeBundle` plugin (`compress-dist` in `vite.config.ts`, implemented in `scripts/compress-dist.ts`) rather than a step chained after `vite build` — **a chained npm step never runs under `vite build --watch`**, which is how desktop keeps its served bundle current (see [Long-running services](#long-running-services-systemd--launchd--tailscale)). The plugin follows the **resolved** `outDir` rather than naming one, so the e2e build (`--outDir dist-e2e`) compresses the directory it just wrote instead of the one nobody is serving. It writes brotli (q11) and gzip (level 9) siblings for compressible types (`.js .mjs .css .html .svg .json .webmanifest .txt .map`) ≥1KB via atomic temp+rename. Per-file failures log a warning and skip; the summary line reports `raw → brotli / gzip (failed: N)`.

Vite empties the output directory on every build, watch rebuilds included, so siblings never go stale — a missing `.br`/`.gz` degrades to identity encoding, it is never served as the wrong bytes.

## Refreshing the screenshots

`doc/assets/` feeds the root README and [doc/main/app/tour.md](../../main/app/tour.md). Every shot ships **twice** — `<name>-light.png` and `<name>-dark.png`. They show the made-up project of `app/ui/tests/e2e/design/world.ts`, so no picture has real content. One spec makes all of them on the isolated server, with the captions of the hero and the frame of the phone:

```bash
cd app/ui
README_SHOTS=/tmp/readme-shots E2E_WORKERS=1 npx playwright test tests/e2e/design/readme.spec.ts
cd ../.. && bash scripts/readme-pictures.sh /tmp/readme-shots   # scale and compress into doc/assets
```

The frame of the phone has the GitHub canvas that its variant is served on (`#ffffff` light, `#0d1117` dark) rather than transparency, since the palette-quantized PNGs below only carry 1-bit alpha and would show jagged corners.

`scripts/readme-pictures.sh` compresses, because the set is committed twice over. PNGs are quantized to a 256-colour palette, which keeps the `.png` extension and therefore every existing reference; GIFs are re-encoded from the recording with a **diff-mode palette**, which is what makes a mostly-static screencast compress.

Do not reach for JPEG: measured on these screenshots it is *twice the size* of the quantized PNG at 2.4× the RMSE, because flat UI plus antialiased text is the case palette compression wins and DCT loses.

The pair is selected by `<picture><source media="(prefers-color-scheme: dark)">`, with the light file as the `<img>` fallback. **That media query reads the browser/OS preference, not the reader's GitHub theme setting** — pinning GitHub to dark on a light OS serves the light image on a dark page, and GitHub's own "Night theme, light default" combination has reported the inverse. GitHub wraps the element in a `<themed-picture>` custom element, but that has never closed the gap ([community#16910](https://github.com/orgs/community/discussions/16910)). The mismatch is accepted: it only affects readers who override the default "sync with system", and the alternative — one theme for everyone — is worse for everyone else. A caption must therefore be true of *both* images in its pair, since no reader sees them side by side.

## Testing

```bash
cd app/server && npm test                                # Server unit tests (vitest)
cd app/server && npm run typecheck                       # tsc; vitest strips types, it does not check them
cd app/server && npm run test:integration                # Pack + clean-prefix install + HTTP (slow)
cd app/ui && npx playwright test                         # Full E2E suite (isolated, static build)
cd app/ui && npx playwright test tests/e2e/foo.spec.ts   # Single spec
cd app/ui && npm run lint                                # ESLint
```

**A worktree needs no build for `npm test` or for E2E.** The server runs from source
under `--conditions=development`, so `yaco-cli/*` and `yaco-codex-transcribe` resolve to
their source, and the E2E command builds the CLI bundle itself. Only
`tasks-read-starvation.test.ts` skips itself without `cli/dist/yaco.mjs`.
-> See: [dev/README.md](../README.md#worktrees-share-the-dependencies-never-the-workspace-links)
for why a worktree resolves its workspace packages to its own checkout at all.

E2E env knobs: `E2E_WORKERS=N` tunes parallelism (default 6; lower on a busy box);
`E2E_SKIP_BUILD=1` reuses the existing `dist-e2e` and the bundles in `cli/dist`
(`yaco.mjs`, `hook.cjs`) instead of rebuilding (fast iteration); `E2E_REUSE=1` runs against the **live dev server** (`5173/3001`, real
`~/.yaco`) for interactive debugging. A worktree ignores it.

`E2E_BROWSER=webkit` runs the specs in the engine of Safari. It is not in `verify` or CI.
Run these before a release, with the WebKit of Playwright (`npx playwright install webkit`):

```bash
cd app/ui && E2E_BROWSER=webkit E2E_WORKERS=4 npx playwright test stale-page markdown-preview \
  mobile-places mobile-reach session-list landscape-mobile terminal-lifecycle
```

The complete suite is not green there: some specs use CDP, the clipboard or a fake
microphone, which the WebKit of Playwright does not have.

### E2E isolation (hermetic, static build)

Every E2E run is hermetic: its own ports + an ephemeral `YACO_HOME`, and each spec
provisions the projects/fixtures it needs there — never the real `~/.yaco`. This
holds for the **main checkout too**, not just worktrees.

- **Isolated server serves a static build.** `resolveDevPorts({ e2e: true })`
  (`e2ePorts.ts`) derives, from the cwd slug (`main`, or `.yaco/worktrees/<slug>`), a
  hashed UI/API port pair + `yacoHome: <tmpdir>/yaco-e2e-home/<slug>`.
  `playwright.config.ts` builds the UI (`vite build --outDir dist-e2e`) and boots
  ONE Hono server (`reuseExistingServer:false`) that serves the static build +
  `/api` + `/ws` on the API port (`BASE_URL` targets it). Serving a build — not
  vite-dev — removes per-request module compilation, so the suite stays reliable
  under machine load. `tests/e2e/preclean.mjs` wipes the ephemeral home pre-boot
  (web servers start before `globalSetup`); the server reads the build dir from
  `YACO_UI_DIST` (= `dist-e2e`) so it never clobbers the served `app/server/ui`. Channels are
  disabled — each run gets a throwaway `YACO_HOME` with no `channels/enabled.json`, so no orphan puppeteer Chromes.
  Its `HOME` is `<yacoHome>/home`, so the provider logs that a spec writes
  (`helpers/chat.ts`) never go into the real `~/.claude` or `~/.codex`; only
  `~/.local` is linked in, for tools that find their payload through `$HOME`.
- **Its own tmux server.** `playwright.config.ts` sets `TMUX_TMPDIR` to
  `<yacoHome>-tmux` and removes `TMUX`, for the specs and the server. The suite
  creates and kills many sessions; on the default server a tmux crash would end
  every session of the user. The teardown kills this server by its socket path.
  `preclean.mjs` starts it with the environment of the app server, because a session
  inherits `HOME` and the provider homes from the tmux server; `globalSetup` refuses to
  run without that. `PATH` comes from the process that makes the session, so only the
  sessions that the app starts find the provider stubs.
- **Self-provisioned fixtures.** `tests/e2e/helpers/workspace.ts`:
  `provisionWorkspace(page, request, { files?, tasks? })` (`tasks` is written to
  `.yaco/plan/tasks/tasks.json`) / `createFixtureProject`
  / `createWorktreeFixture` / `createExternalWorktreeFixture` / `createBinaryFixture`
  / `createBrowseFixture` register temp git projects (each carrying a
  `.yaco-e2e-fixture` marker) and `dispose()` them in `afterEach`; `uniqueFileName()`
  namespaces created artifacts. `createExternalWorktreeFixture` registers a worktree
  at an **external** path (a sibling temp dir, OUTSIDE `.yaco/worktrees/`); its
  marker-bearing parent is swept while the checkout stays clean.
  `global-setup`/`global-teardown` (+ `helpers/cleanup.ts`) sweep leftovers and —
  gated on the marker — never delete real data, even under `E2E_REUSE`.
- **A page shows only the projects and the notices of its own test.** Each spec imports `test` from
  `helpers/test.ts` (lint refuses the one of `@playwright/test`). Its pages leave the
  fixture projects of the other workers out of `/api/projects`, and their sessions out of
  the bell and the notices: they come and go, and would move or cover a button below a tap.
  The folder name of a fixture has the process ID of its worker (`fixturePrefix`). The
  requests of a spec (`request.get`) and the number on the bell still have all.
- **Runtime-registered projects are watched.** `POST /api/projects` now starts a
  file-watcher for the new project (`watchProject`, `project-watcher.ts`), so a
  fixture registered after boot gets live file-tree/git SSE — no need to register
  before the first `goto('/')`.

**Rule: a spec must provision the project(s) it needs via the helper and select by
name** (`selectProject`) — never rely on `projects[0]` or anything already in the
registry. The workspace localStorage key is `yaco-workspace:<project>`,
also for a worktree.

**Fake microphone:** `voice-compose` drives a fake capture session. It is on in Vite
dev and in the E2E build (`VITE_YACO_E2E_FAKE_CAPTURE=1`), and off in a normal build.

### Tab-group workspace surfaces

The working area is a **grid of tab groups**; each group (`tabs` node, ids `group:1…`)
holds a mixed strip of editor tabs (one per file/diff) and terminal tabs (one per
session), each carrying an `instanceId` (`editor`/`editor:2…`, `terminal`/`terminal:2…`).
Devs interact with three surfaces, all spec'd under [doc/main/app/ui/](../../main/app/ui/):

- **Commands** (`workspace/context.ts` → `WorkspaceCommands`): target-resolving
  (`openFile`, `openDiff`, …, routed to the active group) and group ops
  (`splitGroup`, `closeGroup`, `moveTab`,
  `closePane`, `focusPane`, `clickSession`, `openBeside`).
- **Keyboard** (`workspace/useWorkspaceKeyboard.ts`): `Cmd+\` split the active group,
  `Cmd+K Cmd+\` orthogonal, `Cmd+Enter` open-to-side, `Cmd+W` closes the focused tab
  or an empty non-last group, session/tab cycling on the active group.
  -> [keyboard.md](../../main/app/ui/keyboard.md).
- **Voice** (`components/GlobalVoiceControl.tsx`): one desktop control in the App
  top bar, portaled from `WorkspaceScreen`; per-pane mic on mobile.
  -> [app-shell.md](../../main/app/ui/app-shell.md#global-voice-control).

E2E coverage lives in `tests/e2e/multi-instance-{editors,terminals,persistence,mobile}.spec.ts`
(migrated to the group model) plus `workspace-tabs.spec.ts`, `close-surface.spec.ts`,
`shared-state.spec.ts`, and `voice-target.spec.ts`.

### Local Browser Automation Env

This Ubuntu 26.04 desktop uses `~/.bash_env` for browser automation variables that
must be inherited by Workflow-launched Claude/Codex sessions:

- `PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome` makes Puppeteer use system Chrome instead of the Puppeteer-managed Chrome that fails local sandbox startup.
- `PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64` lets this Playwright version install/use managed Chromium on Ubuntu 26.04, whose platform key is not recognized yet.

`~/.bash_env` is sourced from the very top of `~/.bashrc` (`. ~/.bash_env`).
Workflow launches both shell sessions (`$SHELL -li`) and agent sessions (`bash -lic`
via the yaco agent-wrapper script, installed by `yaco agent hooks install` at
`${YACO_HOME}/agent-wrapper.sh`) as login + interactive bash, which sources
`~/.bashrc` → `~/.bash_env` and inherits these vars all the way through to
claude/codex.

## System Specs

For API endpoints, UI shortcuts, workspace behavior, terminal integration, persistence, and file system invalidation details, see:

- [doc/main/app/backend/routes.md](../../main/app/backend/routes.md) — API endpoint reference
- [doc/main/app/ui/keyboard.md](../../main/app/ui/keyboard.md) — UI shortcuts
- [doc/main/app/ui/workspace/](../../main/app/ui/workspace/) — Workspace navigation, editor, sessions
- [doc/main/app/frontend/state.md](../../main/app/frontend/state.md) — State persistence
- [doc/main/app/data-model/api-contracts.md](../../main/app/data-model/api-contracts.md) — File content API, git status API
- [doc/main/app/backend/libs.md](../../main/app/backend/libs.md) — File system invalidation routing
