# Server

Hono-based Node.js backend serving HTTP API, terminal and voice WebSockets, SSE attention push, and the built UI shell.

## Owns

- Server initialization and middleware pipeline
- CORS and origin validation
- WebSocket upgrade handling for terminal sessions and Codex voice takes
- Static file serving for the built React app
- Background service orchestration (watchers, poller)

## Does Not Own

- Route handler logic (see [routes.md](routes.md))
- Library module internals (see [libs.md](libs.md))
- Frontend behavior (see [../frontend/](../frontend/))

## Related Code

`server/src/index.ts`

## Stack

| Layer | Tech |
|-------|------|
| Runtime | Node.js (24.15 or later) + tsx |
| Framework | Hono (HTTP via @hono/node-server) |
| WebSocket | ws (on same HTTP server) |
| Terminal | node-pty 1.1.0, exact version (PTY for tmux attach clients) |

## Initialization Sequence

1. Create the Hono app with, in this order: page headers, `Host` check, CORS, and on `/api/*` the `Origin` check, `gzipJson` and [`once`](#writes-that-lose-their-answer)
2. Register API route groups (`/api/projects`, `/api/files`, etc.)
3. Register health check (`/api/health`) and UI catch-all (`GET *`)
4. Before the bind: `ensureYacoHome()` (creates `${YACO_HOME:-~/.yaco}/`, private, 0700), set the executable bit of the `spawn-helper` of node-pty, and delete old live-text files. A failure ends the process
5. Start HTTP server on `WORKFLOW_PORT` (default 3001)
6. After the HTTP server is listening, start runtime services:
   - `loadProjects()` — read project registry. With a file that it cannot read, the server runs without projects until the repair, which the watcher sees
   - `startSessionReconciler()` — session health/drift GC + safety pass; polls at 60s normally and ~8s after a change of a session or while any agent is `processing`, `starting` or at a startup screen, so interrupt reconciliation and a [stopped start](../../cli/lifecycle.md#unknown-startup-screens) converge quickly
   - `startProjectWatchers()` — global session/project watchers (which wake the attention engine on session/task writes), then recursive project watchers
   - `startAttentionEngine()` — Facet B: boot reconciliation (id-scan `events.jsonl` for open ACT conditions) + change-driven edge detection + the 60s safety tick. Started **after** the watchers so their notify hooks reach a live engine. When the first pass fails, the next signal or tick tries it again
   - `startScheduler()`, the cleanup of old uploads (then each hour), and the channels that are on
7. Attach separate no-server WebSocket handlers for terminal connections, the server events (`/ws/notifications`) and the exact `/ws/voice/codex` bridge

Runtime watchers intentionally start only after the port bind succeeds. A duplicate `tsx watch` child that loses the `:3001` race exits without installing recursive project watchers, so it cannot consume inotify slots or starve the critical `${YACO_HOME:-~/.yaco}/sessions` watcher.

## WebSocket Terminal

The WebSocket server handles upgrade requests at `/ws/terminal/:name`.

Flow:
1. Check `Host` and `Origin`
2. Check the session name: `[a-zA-Z0-9_.-]+`, and no `-` at the start
3. Parse `cols`, `rows`, and validated attach-time terminal palette params (`fg`, `bg`, `cursor`)
4. Take the current name (`terminal.ts#currentSessionName`): when tmux does not have the session, a rename of an agent in the last 60 s gives the new one. Then call `attachSession(name, cols, rows)` to get a PTY handle. `attachSession` calls `assertCanSpawn()` from `pty-capacity.ts` and spawns a new `tmux attach-session` client for shell and agent sessions alike. The socket is paused until the handlers of steps 9–12 are there, so input that arrives during the attach is not lost
5. Each socket owns one `TerminalConnection` record; `cleanupConnection()` is the single path that disposes subs, calls `releasePty()`, and removes the record — `proc.onExit`, `ws.on('close')`, `ws.on('error')`, and shutdown all route through it
6. Subscribe to PTY output on the microtask that resumes the `await attachSession(...)`. That still precedes every PTY I/O turn, so tmux's attach repaint (~30ms after the spawn) and its capability queries land on this subscription. `attachSession` guarantees the gap by awaiting nothing between `pty.spawn()` and its return; there is no startup buffer, and no scrollback either — shell and agent scrollback is tmux-managed. -> See: [libs.md#terminalts](./libs.md#terminalts)
7. For Codex sessions, build a server-side OSC color responder from the trusted agent state file (`provider === 'codex'`) and attach-time palette
8. Pipe PTY output through the OSC responder before WebSocket; Codex OSC 10/11/12 pure color queries are consumed and answered directly with `writePty()`, while normal output continues to the browser
9. Pipe WebSocket `{ type: 'input', data }` keystrokes to PTY
10. Handle resize messages (`{ type: 'resize', cols, rows }`), each answered with an empty message so that the client knows that the socket is alive, and theme changes (`{ type: 'terminal-theme', foreground, background, cursor }`): the responder uses the new palette, and a tmux that subscribed to theme reports (3.6 and later) gets one, so it asks for the colors again
11. Handle text-paste messages (`{ type: 'text-paste', data }`) via `terminal.ts#pasteTextToSession()`: validate the payload, load it into a tmux buffer, and run `paste-buffer -p` against the exact target pane without sending Enter. Used by voice terminal Insert and other external text injection so agent TUIs receive one bracketed paste instead of a slow ordinary input stream.
12. Handle image-paste messages (`{ type: 'image-paste', mime, base64 }`) by writing the bytes into the X11 CLIPBOARD via `clipboard-write.ts` (which resolves only once the image is verified readable back), then forwarding `\x16` (Ctrl+V) so the focused TUI agent (Claude Code, Codex) reads it through its native paste path. Pastes are **serialized per session** and the queue is held for a short window after Ctrl+V, so a rapid re-paste can't replace the clipboard owner while the agent is still reading it — that ownership churn is what dropped the agent onto the hanging `wl-paste` fallback ("Pasting…" freeze). When it fails, the page gets the reason in a **binary** message (`{ type: 'image-paste-failed', reason }`) and shows a toast; each text message is terminal output. Used to forward laptop-clipboard images into a remote desktop's TUI agent — see `lib/clipboard-write.ts` and `lib/clipboard-env.ts` in [libs.md](./libs.md).

Close codes:
- `4001 session_ended` — the PTY exited and tmux has no such session (tmux `/exit`, shell logout). No reconnect. The client closes the pane, unless [a crash took the session](routes.md#sessions).
- `4004 detached` — only the tmux client ended (`detach-client`, `attach -d` elsewhere, a rename during the attach). The page attaches again.
- `4002 pty_capacity` — server is under PTY pressure (soft/hard limit or drain). Client uses a slower 5s→60s backoff with a `[Server overloaded — retrying…]` banner.
- `4003 attach_failed` — unexpected error from `pty.spawn`. Default client backoff.

## WebSocket Codex Voice

`/ws/voice/codex` is a same-origin server bridge, not a browser connection to
ChatGPT. Each accepted socket owns one take: a strict `start` → binary PCM16 →
`finish` downstream sequence and one package-owned upstream dictation session.
The adapter buffers only while upstream starts (4 MiB / 1024-frame bounds),
drains in order after `ready`, and returns only `ready`, `final`, or `failed`.
Protocol violation, idle timeout, disconnect, upstream failure, or server
shutdown cancels and releases both sides idempotently.

Only the server-side `yaco-codex-transcribe` package reads Codex auth and builds
the upstream URL, bearer subprotocol, fixed session configuration, base64
`audio.append`, and terminal-event parser. No token, upstream error body, or
private schema is sent over the browser socket. The upstream upgrade carries
the App-observed `User-Agent: codex-desktop`; the session requests
`streaming_sse` but accepts the App-supported service choice of `streaming_sse`
or `buffered`, while any non-`final_only` delivery mode fails closed. The upstream dictation
interface is hidden behavior observed from the current Codex app, **not an
officially supported public API**; unknown/malformed events fail closed so the
UI can use its cached-Blob Codex batch fallback.

### PTY Capacity Guard

`pty-capacity.ts` tracks a `healthy` / `degraded` / `draining` state machine against darwin's 511-slot PTY table. `attachSession` calls `assertCanSpawn()` before `pty.spawn()` — when state is not `healthy`, it throws `PtyCapacityError` which the WS handler maps to close code `4002`. Starting a shell uses `tmux new-session` directly and does not allocate a node-pty in the server. A 60s unref'd `sweep()` samples actual PTY ownership via `lsof -p <pid> -F tn` and transitions state with 2-sweep hysteresis; on `draining` it closes the tmux attach clients. Tmux sessions themselves stay alive, so long-running shell and agent state survives.

### Dead Connection Detection

A ping/pong heartbeat runs every `WS_PING_INTERVAL_MS` (30s). Each cycle marks all connections as unresponsive, then sends a ping. If a connection doesn't respond with pong before the next cycle, it is terminated. This prevents dead connections (browser crash, network drop) from holding PTY file descriptors for the ~2h TCP keepalive timeout.

### Graceful Shutdown

On `SIGTERM`, `SIGINT`, `SIGHUP`, and normal `exit`, the server stops background reconcilers/watchers, closes every active voice bridge session, destroys all active tmux attach PTYs, and terminates WebSocket connections before exiting. This prevents orphaned upstream voice sockets and `tmux attach-session` client processes from surviving restart. Tmux sessions themselves are unaffected — only the attach clients are closed.

Signal handlers route through `shutdownGracefully()` which **awaits** `shutdownWhatsApp()` before `process.exit(0)`. Without this await, tsx-watch reloads would orphan the Puppeteer Chrome holding the WhatsApp LocalAuth `userDataDir`, leaving a stale `SingletonLock` that blocks the next `initWhatsApp()`. Boot-time recovery for this case is also implemented (see `whatsapp/index.ts`'s `cleanupStaleChromeSingleton()`).

## UI Serving

The served build directory is `<package-root>/ui` by default — `app/server/ui`
in a checkout, the same directory inside the installed package, resolved through
`src/package-root.ts` (-> See: [packaging.md](../packaging.md#the-package-root))
— overridable via the `YACO_UI_DIST` env var (e2e points it at its own
`dist-e2e` build so an isolated run never clobbers the served one — see [doc/dev/app/workflow.md](../../../dev/app/workflow.md#e2e-isolation-hermetic-static-build)). When that dir exists, the server serves it with:
- Content-type detection by **base** file extension (never `.br`/`.gz` — those are content-encoding markers, not media types)
- Immutable cache headers for `/assets/` (hashed filenames)
- SPA fallback: non-asset paths without extensions fall through to `index.html`
- 503 response with instructions if the build dir is missing

The build pipeline writes precompressed `.br` (brotli q11) and `.gz` (gzip 9) siblings next to compressible assets ≥1KB — see [doc/dev/app/workflow.md](../../../dev/app/workflow.md#build). `serveUiFile` reads the request's `Accept-Encoding`, stats the `.br` and `.gz` siblings of the resolved path, and delegates the choice to [`lib/static-encoding.ts`](libs.md#static-encodingts)'s `pickEncoding` helper. On a compressed pick it reads `<path>.br` / `<path>.gz` and sets `Content-Encoding: br|gzip`; on `identity` it reads the base file and omits the header. Every response (compressed or not) has `Vary: Accept-Encoding` so caches key correctly. Content-Length is left for `@hono/node-server` 1.19.14 to derive from the Uint8Array body.

Two subtle invariants:

- **Suffix guard checks the resolved path, not the raw URL.** Direct requests like `/assets/foo.js.br` (or the percent-encoded `/assets/foo.js%2ebr`) must 404 — otherwise a client could fetch raw compressed bytes and mis-interpret them as identity. The check sits **after** `resolveUiPath` (i.e. post-`decodeURIComponent`) so encoded variants can't bypass it.
- **Compressed-sibling reads fall back to identity on ENOENT.** `stat` then `readFile` is racy: a concurrent build can rewrite the served directory between the two calls — routinely so on desktop, where `vite build --watch` rebuilds on every UI source change (see [dev/workflow.md](../../../dev/app/workflow.md#tailnet-mapping---serves-the-built-bundle)). If the chosen `.br`/`.gz` vanishes mid-flight, the handler re-reads the base file, drops `Content-Encoding`, and returns 200. ENOENT on the base file itself is a genuine miss → returns null so the SPA fallback runs.

Negotiation only applies to UI routes (`/`, `/assets/*`, and the index fallback). `/api/*` answers go through `middleware/gzip-json.ts`: a JSON body of 1 KB or more is gzipped when the client accepts it. All other types — SSE, NDJSON search results, raw files — pass through, so each line can flush immediately.

### Voice capture assets

The voice path always records its fallback Blob with the browser-native
`MediaRecorder` (`app/ui/src/hooks/voiceCapture.ts`). The UI build also emits
`codexPcmProcessor.ts` as a roughly 1 KB JavaScript asset; a browser fetches and
instantiates that AudioWorklet only when a caller supplies a PCM sink. It
converts mono input into bounded PCM16 frames. The one-argument capture path
fetches no worklet and creates no `AudioContext`; worklet failure therefore
does not disable MediaRecorder capture.

## Writes That Lose Their Answer

`middleware/once.ts` does each write that has an `X-Request-Id` once, and gives its answer to each copy. The reason is the browser: when a connection dies, it sends the request again by itself, also a POST that already typed a message into the terminal. The answers are in memory for one hour, so that a phone can sleep in between.

`DELETE /api/requests/:id` gives the answer to a page that lost it. An id that the server does not know is refused from then on: the network can still bring the request later, and the user has the text back already. `knownMs` is how far back this server knows all writes: since its start, one hour at most. For an older write nobody knows, and the page says so.

Known limits:

- A proxy that holds the body of a write for more than 10 s, with a restart of the server in the same seconds, can still bring a message after the page said "Not sent": the new server does not know that it was given up.
- A clock that is set back while "Deny and send" waits for the network makes its 70 s longer.
- The same text sent two times within the 4 s to the next read of the log, when the answer to the first was not known and the second fails with an error of the server: the text of the second one is lost.

## Environment Variables

| Var | Default | Description |
|-----|---------|-------------|
| `WORKFLOW_PORT` | `3001` | Server listen port |
| `YACO_LISTEN_ADDRESS` | unset | IP address to listen on; unset or empty is all interfaces. An address that this computer does not have ends the start with an error. The Vite dev server listens on the same one, but on `127.0.0.1` when it is unset. -> See: [security.md](../security.md#listen-address) |
| `WORKFLOW_CORS_ORIGINS` | unset | Comma-separated allowed origins (overrides private-network defaults) |
| `YACO_ALLOWED_HOSTNAMES` | unset | Comma-separated hostnames trusted in addition to loopback, `.local`, and private-LAN addresses — how you reach the app under a LAN or tailnet name. A leading dot allows the subdomains of a domain (`.example.ts.net`), not the domain itself; a bare `.` is dropped with a warning. For origins, ignored when `WORKFLOW_CORS_ORIGINS` is set. The server answers only to these names and to IP addresses. Also read by the Vite dev server for `server.allowedHosts` |
| `YACO_HOME` | `~/.yaco` | Runtime state root |
| `YACO_AGENT_RESTORE` | unset | `on`: after a crash of tmux or of the machine, the server runs `yaco agent restore --auto`. Any other value: nothing starts by itself. Not beside another tool that restores yaco sessions. -> See: [lifecycle.md](../../cli/lifecycle.md#lost-sessions) |
| `YACO_PATH`, `YACO_BIN_DIR` | unset | The `yaco` that the server runs: the file `YACO_PATH`, else `$YACO_BIN_DIR/yaco`, else the first one on `PATH` outside `node_modules/.bin`, else `~/.local/bin/yaco` |
| `TZ` | zone of the computer | When it is set, schedules keep this zone and do not follow a change of the computer |
| `SHELL` | `bash` | The shell of a new shell session |
| `CODEX_HOME` | `~/.codex` | Optional Codex state root. `yaco-codex-transcribe` reads `auth.json` on each inspection/request; YACO never refreshes tokens or writes this file. |
| `GROQ_API_KEY` | unset | Groq API key for Groq STT + formatter and the read-back **spoken rewrite**. It is not required for Codex raw transcription. TTS itself (edge-tts) is keyless, so read-back works without it (raw text). Set in `server/.env` |
| `GROQ_TRANSCRIPTION_MODEL` | `whisper-large-v3-turbo` | Whisper model for speech-to-text |
| `GROQ_FORMATTER_MODEL` | unset | Optional single LLM formatter override. Ignored when `VOICE_FORMATTER_MODELS` is set; otherwise the built-in chain starts with `openai/gpt-oss-120b` |
| `VOICE_FORMATTER_MODELS` | built-in chain | Comma-separated Groq models for the transcript formatter |
| `VOICE_FORMATTER_BASE_URL`, `AUTOCOMPLETE_BASE_URL` | `https://api.groq.com/openai/v1` | Base URL of an OpenAI-compatible API for the formatter with the spoken rewrite, and for inline suggestions |
| `AUTOCOMPLETE_MODELS` | built-in chain | Comma-separated models for inline suggestions; `AUTOCOMPLETE_MODEL` names one |
| `VOICE_TTS_VOICE` | `zh-CN-XiaoxiaoNeural` | edge-tts neural voice for notification read-back. The `*MultilingualNeural` voices return empty audio from the endpoint — use a standard neural voice |
| `VOICE_SPEAK_MODELS` | unset | Comma-separated Groq models for the spoken paraphrase (quality-first); falls back to a built-in chain led by `openai/gpt-oss-120b` (small/fast models translate 中文→English) |
