# API Routes

HTTP API endpoint reference. All routes are prefixed with `/api`. Any `/api/*` path no route matches answers a JSON `404 { error }`; only non-API paths fall through to the UI's `index.html`.

## Owns

- Endpoint signatures, request/response shapes, and HTTP semantics
- Route-level validation and error handling

## Does Not Own

- Business logic implementation (see [libs.md](libs.md))
- Shared type definitions (see [../data-model/types.md](../data-model/types.md))

## Related Code

`server/src/routes/*.ts`

## Endpoints

### Projects

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/projects` | List registered projects |
| POST | `/api/projects` | Register a project (`{ name, path }`) — expands a leading `~`, validates path is absolute and directory exists; starts a file-watcher so a runtime-registered project gets live tree/git SSE without a restart |
| POST | `/api/projects/reorder` | Persist ordered project list (`{ order: string[] }`) |
| DELETE | `/api/projects/:name` | Unregister a project (and stop its file-watcher) |

### Sessions

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/sessions` | All sessions (yaco agent + Workflow-managed shell). Optional `?project=<name>` filter: it also gives the descendants of the sessions of that project that run elsewhere, with their own `project`. Agent sessions read `${YACO_HOME:-~/.yaco}/sessions/*.json` (yaco agent state root); shell sessions read `${YACO_HOME:-~/.yaco}/shell-sessions/*.json` and verify tmux liveness. A tmux session that yaco did not start has `provider: "shell"` and `unmanaged: true`. Response includes `worktree` field for agent sessions (slug extracted from `sessionPath`). One read at a time for each filter: requests during a read share one more read after it, so an answer has each session change from before its request; `summary` comes from a cache that a session change through the app resets |
| GET | `/api/sessions/counts` | `{<project>: {active, total}}` over all sessions; active is `processing`, `starting` or `blocked`. The project list polls this |
| GET | `/api/sessions/lost?createdAt=` | `{lost}`, for a session that is gone: true when its tmux server or the machine ended, so it can come back (`lib/terminal#wasLost`). With a new tmux server only for an hour. A tmux server also ends with its last session: without a server the answer is true when the last list had more than one, or when the machine started after the session |
| GET | `/api/sessions/history` | Session history (Claude JSONL + Codex SQLite). Required `?project=<name>`. Returns `HistorySession[]` (app shape — the server unwraps the CLI's windowed envelope) sorted by modified DESC, default 200-row window, with live session tagging |
| POST | `/api/sessions/start` | Start session (`{ provider, name?, cwd, prompt?, resumeId? }`, `provider` is a catalog id string or `shell`). Project resolved by longest-prefix match (supports worktree cwds). `shell` uses the shell-session path; any other provider is validated against the in-process CLI provider catalog (`yaco-cli/core/agent#providerCatalog`) inside `openAgentSession` and rejected if unknown. When `resumeId` present: idempotency preflight uses same descendant match, passes `--resume` through to `yaco agent start`. Returns resolved handle (not echoed name) when tmux has the pane, before the provider runs. With `resumeId`, `cwd` is that of the history row: the session starts in the registered worktree that holds it, else in the project root, and the answer has `folderGone` when `cwd` does not exist and the start is in the root |
| GET | `/api/sessions/:handle/started` | `{ takesInput }` for a session that was just started: true when its input box is on the screen, false when a dialog waits for the user or no box comes in 10 s after the PID, or 500 with the error of its start. `:handle` is the name from the start, also after a rename. A start is known until 60 s after its result; another handle gets the state of its screen at once |
| POST | `/api/sessions/:handle/continue` | `{provider}` → `{name}`: start a session that goes on with the work of this one, in its `sessionPath`. `lib/session-continue.ts` makes the first prompt from the chat pages: the transcript path, how to read it in parts, the last user prompt, a newer message of another agent, and the last answer, each at most 3,000 bytes after shell quoting because tmux takes about 16 KB per command. 404 for an unknown session, 409 when it has no transcript, its folder is gone, or its transcript changes to another file during the read. Needs a JSON content type (415) |
| GET | `/api/sessions/:handle/chat` | One page of an agent session's chat, and what the agent does now: `{logId, items, start, end, context, live}` (`context`: what the page changes in the state of the session: model, context left, permission mode, folder and branch, background work). No query → the newest page; `?before=<offset>` → the page that ends there, with `&large=1` one of up to 1000 items; `?after=<offset>` → what was appended since (or the newest page; append only if `logId` is unchanged and `start === after`). In-process `readChatPage` and `readLiveTurn`; `live` is null with no open turn. Each read keeps the live text and the watches on it, on the log and on the running tools for 10 s, which send the SSE event `chat` on a change. 400 for a bad cursor, both, or `large` without `before`, 404 for an unknown session. -> See: [../../cli/providers.md](../../cli/providers.md#chat-transcript) |
| GET | `/api/sessions/:handle/chat-images/:log/:offset/:index` | A picture of a prompt, or one that the agent read, only out of the log of this session (`readChatImage`), or of its subagent with `?agent=`: `log` is the `logId` of a chat page, `offset` that in the key of the item. The type is known by the content: PNG, JPEG, GIF, WebP. 404 when the session now has another log, or there is no such picture; 413 over 10 MB, or when the record of Claude is over 32 MB; one of Codex gives 404 then. The browser keeps the answer for a day |
| GET | `/api/sessions/:handle/chat-texts/:log/:offset/:index/:part` | All of a text that a chat page has cut, as plain text (`readChatText`). `offset` and `index` are the key of the item, `part` is `input`, `text` or `diff`. The log and `?agent=` are checked as for a picture. 404 when there is no such text; 413 over 2 million characters, or when the record is over 32 MB |
| GET | `/api/sessions/:handle/subagents/:agent/chat` | One page of the log of a subagent, with the queries and the shape of `/chat`, and `subagent: {name, role?, callId?}` (`callId`: Claude only); `live` is null. `:agent` is its id, or for Claude that of the call that started it. It sets no watch. 404 when it is no subagent of that session or has no log yet. -> See: [../../cli/providers.md](../../cli/providers.md#subagents) |
| GET | `/api/sessions/:handle/subagent-steps` | `?agent=<id>&agent=<id>…`, at most 50 → `{<id>: <last call or text>}`; one that is not known is absent |
| POST | `/api/sessions/:handle/send` | `{text, images?}` → `yaco agent send --stdin --if-ready [--image <path>]…`, verbatim. `images` has at most 5 names from `POST /api/uploads`, and `text` can then be blank. 400 when an image is no longer there. **409 unless the session is `idle` or `processing`**: a send ends with Enter, and Enter accepts an open permission or startup dialog. 409 also when the terminal does not show its input box, when that box holds typed text, or when another send is at work. 400 for blank text, 404 for an unknown session. With `draft: true` the text goes into the empty input box and is not sent (`--draft`), without images |
| POST | `/api/sessions/continue-stopped` | `{sessions: [handle]}` → `yaco agent continue`: goes on after a usage limit. 409 with the reasons when one did not |
| POST | `/api/sessions/:handle/interrupt` | `yaco agent interrupt` (one `Escape`), then looks at the input box: one when the command has the proof that the turn ended (0.5 to 0.7 s), else for up to 2 s after the key → `{inputHeld}`: it holds text now. `{inputHeld: false}` and no key when the session is not `processing`, so also while it is `blocked`. 409 with the reason when it is `processing` but the terminal shows a dialog, 404 for an unknown session |
| GET | `/api/sessions/:handle/composer` | `{skillPrefix, filePrefix, commands, skills}`: what a message to the agent can name, read from the working directory of the session. In-process `readComposer`. 404 for an unknown session. -> See: [../../cli/providers.md](../../cli/providers.md#composer) |
| GET | `/api/sessions/:handle/files` | The search index below the working directory of the session, with paths relative to it. Same builder as `/api/files/:project/search-index` (`lib/search-index.ts`). 404 for an unknown session |
| GET | `/api/sessions/:handle/menu` | `{menu}`: null, or `{closes}` for a [menu of the TUI](../../cli/providers.md#menus) that has the keys. One tmux capture, and none unless the session is `idle` or `processing` |
| GET | `/api/sessions/:handle/mode` | `{mode?}`: the permission mode in the footer of Claude, null for the default one. Absent when the footer does not say it, and for Codex. One tmux capture |
| POST | `/api/sessions/:handle/close-menu` | `yaco agent close-menu` (one `Escape`). 409 when Escape does not surely close what the terminal shows |
| GET | `/api/sessions/:handle/models` | `{models: [{name, detail}], efforts}` → `yaco agent model`. 409 when the list is not kept yet and the session is not idle |
| POST | `/api/sessions/:handle/model` | `{model, effort}` → `yaco agent model --set`: for this session only. 409 when the menu does not offer it, or the terminal shows something unknown |
| GET | `/api/sessions/:handle/suggestion` | `{text}`: the reply that the TUI suggests in its empty input box, or null. One tmux capture, and none unless the session is `idle` and its provider suggests replies. 404 for an unknown session |
| GET | `/api/sessions/:handle/prompt` | `{prompt}`: what a `blocked` session asks, else null. `{id, questions, agentType?, agentId?, answerable, reason?, note?}`, or `permission` and `cwd` in place of `questions`; without `id` it is not known what the screen shows. One tmux capture and an in-process `readPromptView`; none unless the session is `blocked`. 404 for an unknown session. -> See: [../../cli/prompts.md](../../cli/prompts.md#which-prompt) |
| POST | `/api/sessions/:handle/answer` | `{id, answers: [{options, text?}]}` for a question, `{id, decision: "allow"|"deny", text?, row?}` for a permission request (only a plan has `text`, for its denial, and `row`, the other row that approves), or `{id, show: true}` to scroll a dialog of Claude into view → `yaco agent answer --stdin`. `{already: true}` when this answer had gone out. 400 for an answer that does not fit, 409 when the terminal does not show this prompt untouched, 409 with `partial: true` or 500 with `unknown: true` when keys went out: only the terminal can tell. A retry with the same body is safe |
| GET | `/api/sessions/:handle/text?lines=` | `{text}`: the pane text of an agent or shell session, scrollback included, to copy on a touch device. `lines` default 1,000, at most 10,000 |
| POST | `/api/sessions/:handle/rename` | `{name}` → `yaco agent rename <handle> <name>` |
| POST | `/api/sessions/:handle/close` | Close session. An agent: `yaco agent kill <handle>`. A shell: the complete tmux session. Body `{ provider }` is that of the row; when the session is not that kind any more, 409 and nothing ends. A refusal of the CLI comes with its reason and status. Without it only an agent or a shell of the app is closed |

### Uploads

Images for chat messages (`routes/uploads.ts`, `lib/uploads.ts`). -> See: [../ui/chat-view.md](../ui/chat-view.md#images)

| Method | Path | Description |
|---|---|---|
| POST | `/api/uploads` | The image is the body, as `application/octet-stream`. → `{name}`, made by the server. 413 over 10 MB, 415 when the content is not PNG, JPEG, GIF or WebP, 500 with the reason when the disk is full; no part of the file stays |
| POST | `/api/uploads/files?name=` | Any file for the agent to read, as the image above. → `{path}`, `uploads/files/<uuid>/<plain name>`. 413 over 10 MB, 400 when it is empty, 500 as above. Deleted after 7 days |
| GET | `/api/uploads/:name` | The image, for a thumbnail. 404 when it is not there or the name is not one that the server made |

### Usage

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/usage` | Run `yaco agent usage --json`, validate and unwrap the CLI envelope to `ProviderUsage[]` |
| POST | `/api/usage/refresh` | Run `yaco agent usage --fresh --json` to force both provider probes |

| GET | `/api/usage?provider=<p>&account=<name>` | Run `yaco agent usage <p> --account <name> --json` for one saved login |

### Accounts

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/accounts` | Run `yaco agent account list --json` |
| POST | `/api/accounts/save` | Body `{provider}` (JSON content type required); run `yaco agent account save` |
| POST | `/api/accounts/use` | Body `{provider, name}` (JSON content type required); run `yaco agent account use` |

The usage routes preserve partial-provider results from the CLI and allow 135 seconds, so a saved login has time for a wait for its lock and a provider token refresh. `save` and `use` have 30 seconds, because they wait for a quota read that has the profile. A total CLI failure maps `USAGE`/`INVALID` → 400, `NOT_FOUND` → 404, `CONFLICT`/`LOCK` → 409, `RATE_LIMIT` → 429, and unknown failures → 500.

### Schedules

Sessions that start at set times (`routes/schedules.ts`). The GET reads in process, and each write is a [`yaco schedule`](../../cli/schedule.md) command. -> See: [../ui/schedules.md](../ui/schedules.md)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/schedules` | `{timeZone, schedules}`. A schedule is `{id, name, project, provider, prompt, cron, session, enabled, nextRun, lastRun, earlierRuns}`; `lastRun` is null or a run, and `earlierRuns` has those before it, the newest first. A run is `{at, project?, session?, error?, newBecause?, dueAt?, skippedAt?, skipReason?}` |
| POST | `/api/schedules` | Create one from `{name, project, provider, prompt, cron, session?, enabled}`; `session` is `new` (default) or `same`. 400 with the reason |
| PATCH | `/api/schedules/:id` | Change the fields in the body. The project of a schedule that is off can be a removed one |
| DELETE | `/api/schedules/:id` | Delete it and its last runs. Its sessions stay |
| POST | `/api/schedules/:id/run` | Start it now. 409 while the last run works or its session takes no text, or when it started in this minute. A start that fails answers 500 with the reason, and `lastRun.error` has it too |

Each write needs a JSON content type (415).

### Files

All file routes support a `?worktree=<abspath>` query param — when present, `withProject` resolves operations to that worktree's checkout. The value is an absolute path that must `realpath`-match a `git worktree list` entry of the project root (else 404); see [middleware/project.ts](libs.md).

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/files/:project` | Root-level file listing (lazy — dirs have `children: []`, gitignored entries marked, colocated-repo dirs flagged `colocated: true`) |
| GET | `/api/files/:project/search-index` | Flat list of all file paths for Cmd+P search. Uses `git ls-files --cached --others --exclude-standard` (fast, honors `.gitignore`); falls back to recursive walk for non-git projects (at most 100,000 files). 500 when git does not end in 60 s. Also recovers files inside **top-level** symlinked directories — nested symlinked dirs are not indexed (avoids full-tree walk on large monorepos). Symlink walker is loop-safe via per-recursion-path realpath ancestor tracking. **Colocated-repo aware:** also runs `git ls-files` per detected colocated repo (`cwd=<repo>`) and merges with a `<repo>/` prefix (host first, then repos sorted by prefix), one shared `seen` set — so a plan repo kept out of host git via `info/exclude` is still searchable, while the repo's own `.gitignore` still hides its logs/locks. -> See: [colocated repos](#colocated-repos) |
| GET | `/api/files/:project/children?dir=...` | One directory's immediate children (lazy expand on demand). Flags colocated-repo dirs the same way at any depth, so `?dir=.yaco` returns `plan` with `colocated: true` |
| GET | `/api/files/:project/content?path=...` | Read file — returns `{ content, path, revision }`, the text of a file with only CRLF line ends has `\n`; plus `readOnly: true` when the bytes are not UTF-8 (max 1MB → **413** above; the editor then shows a *too large* notice, HTML still previews via `/raw`) |
| GET | `/api/files/:project/raw?path=...` | Serve raw file inline, streamed; honours a single `Range: bytes=` (**206**, unsatisfiable → **416**). Max 20MB, except video (uncapped — played by range). MIME map: `.png/.jpg/.jpeg/.gif/.svg/.webp/.ico/.bmp` + `.pdf` + `.mp4/.m4v/.mov/.webm`; everything else → `application/octet-stream`. **`.html` is deliberately not mapped** — octet-stream means `GET /raw?path=…html` can't render attacker HTML on the app origin; the HTML preview fetches it **as text** instead (see [editor-and-preview](../ui/workspace/editor-and-preview.md#large-files-over-the-content-cap)) |
| PUT | `/api/files/:project/content?path=...` | Write file (`{ content, baseRevision? }`) — a file with only CRLF line ends keeps them; returns `{ revision }`, 409 on conflict, or 415 when the file on disk is not UTF-8. A file that does not exist is created with its folders (**201**); a dead symlink is a 404. This route, `/raw` and the read answer 400 for all that is not a regular file |
| POST | `/api/files/:project/create-file` | Create empty file (`{ path }`) — mkdir -p parents |
| POST | `/api/files/:project/create-dir` | Create directory (`{ path }`) |
| POST | `/api/files/:project/rename` | Rename file/folder (`{ oldPath, newPath }`). 409 when `newPath` exists |
| POST | `/api/files/:project/move` | Move to directory (`{ sourcePath, destDir }`; `''` is the root). 409 when the name is taken there, also by a move at the same moment |
| POST | `/api/files/:project/delete` | Move a file, folder or link to the trash (`{ path }`) → `{ undo: id }`. 409 with `noTrash: true` and `folder` when one rename cannot do it; `{ path, forever: entry }` with the `entry` of that answer then deletes it recursively, and nothing else that has its place now. -> See: [libs.md](libs.md#trash) |
| POST | `/api/files/:project/restore` | Undo of a delete (`{ id }`). 409 when the old place is taken or its folder is a link now, 404 when it is not in the trash any more or the server started again |
| POST | `/api/files/:project/reveal` | Reveal file in OS file manager (`{ path }`) — `open -R` on macOS, `xdg-open` on Linux |

### Git

All git routes support the `?worktree=<abspath>` query param via `withProject` middleware (same realpath-allowlist contract as the file routes). `/status`, `/diff`, and `/baseline` are **colocated-repo aware** (-> See: [colocated repos](#colocated-repos)); the `/compare` ref-diff stays host-rooted.

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/git/:project/refs` | Branches, tags, recent commits (500) — returns `{ branches: string[], tags: string[], recentCommits: { hash, subject, date, author }[] }`. 5s in-memory cache per checkout. When git does not answer in 5 s: the last answer, or 500. Log format: `%h\t%ci\t%an\t%s` |
| GET | `/api/git/:project/status` | Git status — returns `{ changes: [{ path, status, from? }], stale: boolean, noRepo?: true, stats? }`; `noRepo` is a project folder that is in no git repository and has none in it. Aggregates the host **plus every colocated repo** (`git status` + `git diff HEAD --shortstat` per repo; the files of a new folder come from `git ls-files`, above 500 new files the folder is one entry), prefixing a colocated repo's paths with `<repo>/`; status `C` is a file with a merge conflict; deterministic order (host first, repos sorted by prefix), one shared `seen` set. One run at a time for each checkout: requests during a run share one more run after it, so an answer has the file changes from before its request. Snapshots key by `<effectivePath>\0<repoPrefix>` (so a worktree never inherits the primary's colocated changes). Partial failure: `stale:true` if any repo's git fails (that repo falls back to its last snapshot); `stats` is summed across repos and omitted while stale |
| GET | `/api/git/:project/diff?path=...` | Unified diff for a file. A renamed file is compared with its old path. Optional `&base=REF&compare=REF` for ref-to-ref diff (host-rooted, from the same merge base as `/compare`); without them falls back through: `git diff HEAD` → `git diff --cached HEAD` (staged) → `--no-index /dev/null` (untracked), run in the file's **owning repo** via `colocatedFileRepo` — a colocated logical path (`.yaco/plan/foo.md`, path-boundary so `.yaco/plan2/x` ≠ `.yaco/plan`) diffs against that repo's HEAD (works for deleted files); a host symlink is never followed outside the project (git never runs in an external location) |
| GET | `/api/git/:project/baseline?path=...` | File's HEAD content for editor-buffer diffing (gutter) — returns `{ content, exists }`. Via `resolveBaseline`: an existing file follows its symlink target's HEAD blob (so the gutter diffs real content, not the link text); a deleted colocated file resolves to its own repo's HEAD; `exists:false` when untracked or the target is outside any repo |
| GET | `/api/git/:project/compare?compare=REF` | File list changed between two refs — optional `&base=REF`, else the branch that the worktree began at (`yaco-base`, -> See: [worktree.md](../../cli/worktree.md)), `main`, `origin/main` or `master`, the first that is there (`heads/main` when a tag is named `main` too). Returns `{ base, files: GitChange[], stats: { added, deleted }, commits: { hash, subject }[] }`; `commits` has the newest 100 that `base` does not have, without merges, for the folder of the project. Starts at the merge base of the two; refs without one, and `Working Tree` as base, are compared directly. Status letters: M/A/D (a rename is M with `from`). Here and in `/diff`, one of the two can be `Working Tree`; as `compare` it also has the untracked files, as U. 400 if compare is missing or git does not know it, 500 on another git error. Host-rooted (cross-ref colocated diff is out of scope) |

#### Colocated repos

A **colocated repo** is a directory that is its own git repo but is deliberately kept out of the host repo (the motivating case: a private `.yaco/plan`, excluded via `.git/info/exclude` by [`yaco plan init`](../../cli/plan.md)). `lib/colocatedRepos.ts` `getColocatedRepos(projectPath)` takes as candidates every depth-1 child whose `.git` exists (dir or worktree file) plus `.yaco/plan` when `.yaco/plan/.git` exists, and keeps a candidate when **nothing at or under it is in the host index** (one `git ls-files -z` read) and it is **not matched by the root working-tree `.gitignore`** (the same source the tree's dimming uses, so detection and dimming never disagree). A tracked `.yaco/plan` (no `.git`) is an ordinary host directory. Result is cached by `realpath(projectPath)` for a short TTL (no watchers). The read-only git surfaces above mirror across the host + each detected repo so a colocated repo shows up first-class (searchable, changes/diffs, undimmed tree) without ever entering host git. -> See: [lib/colocatedRepos.ts](libs.md), [yaco plan init](../../cli/plan.md)

### Attention & SSE

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/notifications/stream` | The events of `/ws/notifications` as SSE, for a page from an older version — events: `attention` (live part of the projected `AttentionSnapshot`), `refresh`, `ui-state:changed`, `chat` (30s heartbeat). The stream of a client that does not read ends above 1 MB of unsent data. No per-item notification event |
| GET | `/api/attention/feed?limit=&before=` | Live attention snapshot + bounded/paginated Recent history. `limit` default 50, max 200, 0 for the live part alone; `recentDone` lists the newest 200 tasks with a `task_done` in Recent; `before` is the opaque composite cursor; response carries `nextBefore` |
| POST | `/api/attention/ack` | `{ scope: 'project'\|'session'\|'task', project, key? }` — server-stamped, monotonic-max ack (rejects/clamps a future or lower value). 204 |
| POST | `/api/attention/clear` | `{ project }` — set the project's monotonic `recentClearedAt`. 204 |
| POST | `/api/attention/dismiss` | `{ project, kind: 'session'\|'task', key, generation }` — tombstone one ACT generation; a question of `yaco agent ask` is deleted in place of that. Requires an exact live `needsYou` match on project+kind+key+generation; **204** match, **409** stale/resolved, 400 bad body. Writes no watermark |
| POST | `/api/attention/answer` | `{ generation, option }` — send the chosen option of a question of `yaco agent ask` to its session. 400 no such option; 409 when the question is closed or changed, or the session is not ready |
| POST | `/api/attention/draft` | `{ generation }` — leave the start of an answer to that question in the empty input box of its session (`send --draft`). 409 when the question is closed or changed, or the box is not free |

### Web Push

All routes refuse a disallowed `Origin` with 403. -> See: [Web Push](../ui/notifications.md#web-push)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/push/key` | `{ publicKey }` — the VAPID key that a browser subscribes with |
| POST | `/api/push/subscribe` | `{ endpoint, keys: { p256dh, auth } }` — add or refresh this device. 204; 400 when it is not a subscription of a known push service |
| POST | `/api/push/unsubscribe` | `{ endpoint }`. 204 |
| POST | `/api/push/shown` | `{ endpoint, generations }` — a page on this device has shown these items, so do not push them to it. 204 |
| POST | `/api/push/seen` | `{ generations }` — the user is at a page that shows these items, so push the answers in it to no device; a block is still pushed. 204 |

### WebSocket

| Protocol | Path | Description |
|----------|------|-------------|
| WS | `/ws/terminal/:name?cols=N&rows=N&fg=%23rrggbb&bg=%23rrggbb&cursor=%23rrggbb&project=P` | Terminal PTY attached to tmux; palette params let app/server answer Codex OSC color probes at the PTY bridge; `project` scopes session selection in the UI |
| WS | `/ws/notifications` | The server events of a page: `attention`, `refresh`, `refresh:scoped`, `ui-state:changed`, `chat`, and a `heartbeat` each 30 s. The socket of a client that does not read ends above 1 MB of unsent data. -> See: [../data-model/api-contracts.md](../data-model/api-contracts.md#sse-protocol) |
| WS | `/ws/voice/codex` | Same-origin, one-take PCM16 bridge to the server-owned Codex dictation session; no credential or upstream schema crosses to the browser |

### Voice

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/voice/status` | Codex/Groq STT capabilities, formatter capability, and config |
| POST | `/api/voice/transcribe` | Transcribe one recording with an explicit Codex or Groq provider |
| POST | `/api/voice/format` | Format a whole transcript (formatter only) |
| POST | `/api/voice/speak` | Notification text → neural spoken audio (Groq rewrite + edge-tts) |

**`GET /api/voice/status`**

Returns independently derived STT provider and formatter capabilities so the UI can gate recording and formatting separately.

Example with both providers available:
```json
{
  "enabled": true,
  "providers": {
    "codex": { "available": true },
    "groq": { "available": true, "model": "whisper-large-v3-turbo" }
  },
  "formatter": {
    "available": true,
    "models": ["openai/gpt-oss-120b"]
  },
  "maxUploadBytes": 20000000,
  "tts": { "enabled": true, "voice": "zh-CN-XiaoxiaoNeural" }
}
```

Example with neither STT provider available:
```json
{
  "enabled": false,
  "providers": {
    "codex": { "available": false, "reason": "missing_auth" },
    "groq": { "available": false, "reason": "missing_api_key" }
  },
  "formatter": { "available": false, "reason": "missing_api_key" },
  "maxUploadBytes": 20000000,
  "tts": { "enabled": true, "voice": "zh-CN-XiaoxiaoNeural" }
}
```

Top-level `enabled` is **STT-only**: it is true when at least one provider is available. `providers.codex` comes from local auth metadata inspection only; status never uploads probe audio. Codex reasons are `missing_auth`, `unsupported_auth`, `invalid_auth`, or `expired_auth`. `formatter.available` depends only on `GROQ_API_KEY`, so Codex raw transcription works without a formatter. The nested `tts` remains keyless and does not affect mic readiness.

The raw-transcript path depends on the selected provider. Groq records one
continuous take and uploads it once to `/transcribe`. Codex is
**streaming-first**: recording keeps the same whole-take Blob while a parallel
AudioWorklet sends PCM16 through `/ws/voice/codex`; Stop drains PCM and asks for
the final. A non-empty final skips `/transcribe`. If streaming is unavailable,
fails, times out, or returns empty, the client uploads the cached Blob once to
`/transcribe` with `provider=codex`. This is transport fallback within Codex,
not provider failover. Both providers call `/format` only after raw text exists
and only when Auto format (off by default) is enabled and the formatter is
available.

**`WS /ws/voice/codex`** — exact one-take downstream protocol.

- Client: `{ "type": "start", "sampleRateHz": N }` → zero or more binary
  little-endian PCM16 frames → `{ "type": "finish" }`.
- Server: `{ "type": "ready" }` → `{ "type": "final", "text": "..." }`
  or `{ "type": "failed" }`, then close.
- The server rejects disallowed origins, invalid ordering/shapes, odd or empty
  PCM frames, and bounded-buffer overflow. Browser disconnect cancels the
  upstream session. Stable `failed` is the only upstream failure information
  exposed to the client.

**`POST /api/voice/transcribe`** (`multipart/form-data`) — provider-selected STT.

Request fields:
- `audio` (file, required) — one whole-take recording (typically `audio/webm;codecs=opus`, or `audio/mp4` on Safari). MIME-allowlisted (`audio/wav`, `webm`, `ogg`, `mpeg`, `mp4`, `m4a`, `flac`); when the part is typeless / `application/octet-stream`, the file extension is used instead.
- `provider` (string, required) — exactly `codex` or `groq`; there is no default or server-side failover.
- `language` (string, optional) — ISO-639-1 hint for Whisper
- `context` (string, optional) — tiny vocabulary-bias snippet used only by Groq; `buildWhisperPrompt` keeps a capped tail (Groq 224-token `initial_prompt` limit). Codex receives no Groq-specific prompt.

Response (silence yields `{ "text": "" }`):
```json
{ "text": "git status dash s b" }
```

**`POST /api/voice/format`** (`application/json`) — multi-model LLM formatter only.

Request body `{ text, surface, filePath? }`:
- `text` (string, required) — joined raw transcript; capped at `VOICE_MAX_TRANSCRIPT_CHARS` (8000) → 413 before any model call
- `surface` (string, required) — `editor` or `terminal`
- `filePath` (string, optional) — active editor file. Validated as an **opaque repo-relative path** (`promptFilePath`): rejects absolute paths, `..` traversal, URL/drive prefixes, control chars, and anything outside `[A-Za-z0-9._@+/-]` (so it can't inject prompt text); blank → dropped.

Formatter pipeline: shared speech-to-writing prompt + optional file-type context, tries models in order via `openai` SDK, strips thinking tokens.

Success (`formattingStatus: "formatted"`):
```json
{ "displayText": "git status -sb", "formattingStatus": "formatted" }
```

Formatter failure (`formattingStatus: "fallback_raw"`):
```json
{ "displayText": "...", "formattingStatus": "fallback_raw", "warning": "Formatting failed; showing raw transcript." }
```

Empty/blank transcript (`formattingStatus: "empty"`, 200, no model call):
```json
{ "displayText": "", "formattingStatus": "empty" }
```

**`POST /api/voice/speak`** (`application/json`) — notification text → neural mp3.

The **output** half of voice (read-back), independent of the STT pipeline above:
**no `GROQ_API_KEY` gate** — TTS works keyless on the raw text; a key only adds the
spoken rewrite. Request body `{ text }`:
- `text` (string, required) — the notice (the agent's near-full final message); capped at `VOICE_MAX_SPEAK_CHARS` (2400, counted by codepoints) → 413.

Flow: validate → blank `text` → `204` → paraphrase into spoken text when keyed
(`rewriteForSpeech`, `speakable` otherwise) → re-validate (trim + re-cap, raw on empty) →
`synthesizeSpeech` (edge-tts) → `200 audio/mpeg` bytes (`Cache-Control: no-store`). The
client plays the mp3 and degrades to browser TTS on any non-200; a 502 has the text for it in `spoken`. -> See:
[../ui/notifications.md § Voice read-back](../ui/notifications.md#voice-read-back-tts), [libs.md § tts.ts](libs.md#ttsts).

**Error responses** — stable JSON `{ "error": "<message>" }`:

| Condition | HTTP | `error` message | Route |
|-----------|------|-----------------|-------|
| Missing GROQ_API_KEY | 503 | Voice input is unavailable. Set GROQ_API_KEY. | Groq transcribe / format |
| Codex auth missing/invalid/unsupported | 503 | Codex transcription is unavailable. Sign in with Codex. | Codex transcribe |
| Codex auth expired / upstream 401 | 503 | Codex login has expired. Sign in again. | Codex transcribe |
| Missing/unknown `provider` | 400 | Invalid transcription provider. | transcribe |
| Invalid form / missing audio / non-string `language`\|`context` | 400 | Invalid voice recording. | transcribe |
| Unsupported audio format | 400 | Unsupported audio format. | transcribe |
| Audio > 20 MB | 413 | Recording too large. Keep it short. | transcribe |
| Invalid JSON / `surface` / `filePath` | 400 | Invalid request. | format |
| Transcript > `VOICE_MAX_TRANSCRIPT_CHARS` | 413 | Transcript too long. | format |
| Invalid JSON / non-string `text` | 400 | Invalid request. | speak |
| `text` > `VOICE_MAX_SPEAK_CHARS` | 413 | Text too long. | speak |
| edge-tts synthesis failed | 502 | Speech synthesis failed. | speak |
| Upstream rate limit | 429 | Rate limit reached. Try again shortly. | both providers |
| Codex 403 / other upstream / timeout/network | 502 | Transcription failed. Try again. | Codex transcribe |
| Groq upstream timeout/network | 502 | Transcription failed. Try again. | Groq transcribe |

On a 429, `/transcribe` forwards either provider's upstream `retry-after` header so the
client backs off precisely — `useVoice.ts` parses it (seconds or HTTP date),
waits, and retries the upload once.

Audio is never persisted to disk. API keys and Codex OAuth credentials are never exposed to the browser or downstream WebSocket messages. `yaco-codex-transcribe` reads `${CODEX_HOME:-~/.codex}/auth.json` for each operation, accepts only `auth_mode: "chatgpt"`, and never reads a refresh token, refreshes credentials, or writes the Codex-owned file. Its upstream WebSocket uses the App-observed ordered subprotocols plus `User-Agent: codex-desktop`, requests `provider_mode=streaming_sse`, accepts the service-selected `streaming_sse` or `buffered` mode, and requires `transcript_delivery_mode=final_only`. The ChatGPT dictation WebSocket and batch transcription endpoint are hidden interfaces observed from the current Codex app, **not officially supported public APIs**. Either may change or reject a host/account; unknown streaming messages and segment/delta delivery fail closed and the browser receives only `failed`, while batch 403 remains a provider failure rather than starting a browser/Cloudflare challenge flow.

Streaming keeps one take and one upstream
dictation session instead.

### Tasks

The **GET reads in process** — `yaco-cli/core/task#readTaskList({repoRoot, workset:'all'})`, the same function `yaco task list` renders — and every **mutation still spawns** `yaco task <sub> --json`. That split is the point: task mutation is one authority (lock + repository gate + write), and half of it inside this process is how two writers end up disagreeing about who owns the file. It is also what makes the read cutover independently reversible. -> See: [../../cli/read-path.md](../../cli/read-path.md) for the same split across all five cutovers, and the rollback statement for each.

Both halves share one error table. A spawned failure arrives as the `{ok:false,error}` envelope and the in-process read returns a `Result` `Err`; either way `code` → HTTP status is `USAGE`/`INVALID` → 400 (with `details` preserved), `NOT_FOUND` → 404, `CONFLICT`/`LOCK` → 409, others → 500, and the message reaches the client verbatim. The spawn timeout is `DEFAULT_TASK_LOCK_TIMEOUT_MS + 5_000` (imported from `yaco-cli/core/task`) so a held lock surfaces as a structured 409 instead of an opaque 500; a `set` with `state: done` gets `YACO_TASK_DONE_TIMEOUT_MS`, because it runs the exit gate. Path resolution (the fixed `.yaco/plan/tasks`) stays owned by the CLI on both paths.

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/tasks/:project` | In process: `readTaskList({repoRoot: project.path, workset: 'all'})` — **no spawn**. Returns **all worksets** (active, backlog, archive); the workspace filters client-side. Response enriched with `worktreeStatus` for each task that has a `worktree` field (resolved via `getWorktreeStatuses`). `hint` tells how to move the plan of a project with an old layout; the empty task graph shows it. One read at a time for each effective project path: requests during a read share one more read after it, so an answer has each task change from before its request |
| PATCH | `/api/tasks/:project/:taskId` | Partial task update (`yaco task set <id> --data <json> --json`); returns the updated task body |
| POST | `/api/tasks/:project/:taskId/agents` | `{ session }`: links a session to the task (`yaco task attach`) |

### Worktrees

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/worktrees/:project` | `{ worktrees: WorktreeInfo[] }` — every entry of `git worktree list --porcelain` run in the project root, **including the primary checkout and worktrees created outside `.yaco/worktrees/`** (git is the source of truth, not `tasks.json`). Each `WorktreeInfo` = `{ id, name, branch, head, isPrimary, dirty, ahead, behind, rebasing? }`: `id` is the worktree's absolute path (stable identity); `name` is `"<repo> (primary)"` for the primary, else the directory basename; `branch` is `task/foo`/`(detached)`/`(bare)`; `head` is the short sha; `ahead`/`behind` count against `main`, else `origin/main`, else `master`; `dirty` of a checkout with no signal of the watcher is reused for 10 s, and for up to a minute in a repo with hundreds of worktrees; flags that take more than 1 s come later, with a `worktrees` signal. Shares `listRegisteredWorktrees()` + `worktreeStatuses()` with the task-badge enrichment (see [libs.md § worktree.ts](libs.md#worktreets)). One read at a time for each project; requests during it share one more read. |
| POST | `/api/worktrees/:project` | `{ name }` → `{ id, reused }`. Runs `yaco worktree create <name> --json` in the project root, so the slug rule, the base branch and the provision script are those of the CLI. `id` is the real path, the same as in the list. `reused` = the worktree or its branch was there before. An error has the reason of the CLI. The `worktrees` and `tasks` signals go out in each case, because a provision script that fails leaves a worktree; the same request then goes on with it. Limit 290 s |

### Search

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/search/:project/text` | Cross-file text search via ripgrep — streams NDJSON, the files in the order of their paths. A line over 500 characters is cut to the part around the match |

**Query params:**
- `q` (required) — search pattern
- `regex` — treat as regex (default: false)
- `caseSensitive` — override smart-case (default: unset, smart-case applies)
- `wholeWord` — word boundary matching (default: false)
- `glob` — file glob filter (e.g., `*.ts`)
- `context` — context lines, 0–5 (default: 1)

**NDJSON message types:**
```
{"type":"match","file":"src/foo.ts","line":42,"matchedText":"foo","text":"..."}
{"type":"context","file":"src/foo.ts","line":41,"text":"..."}
{"type":"done","matchCount":127,"fileCount":23,"durationMs":45,"capped":false}
{"type":"error","message":"..."}
```

Hard-cap: 5000 matches (kills `rg` when reached, `capped: true` in done message). Hard-ignored: `.git`, `node_modules`, `dist`, `build`. Requires `rg` on PATH (returns 503 if missing).

### Inline Suggestions (Autocomplete)

Backs the markdown-only inline-suggestion editor feature. Non-project-aware in v1 (active-draft context only — no disk reads), so these routes are mounted under the bare `/api/autocomplete` prefix without `withProject`. Files/route/env are **not** renamed in v1 (the legacy `autocomplete` names are kept).

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/autocomplete/status` | Feature availability — returns `{ enabled, model }`. `enabled` is false when `GROQ_API_KEY` is unset; the client gates requests on it (60s backoff). |
| POST | `/api/autocomplete/complete` | Markdown continuation. Body `{ prefix, suffix, filePath? }` → returns `{ prediction }` (at most two lines to insert, possibly empty). |

**`POST /api/autocomplete/complete`**

- `prefix` / `suffix` (string, required) — text before/after the cursor from the active editor draft.
- `filePath` (string, optional) — repo-relative path, validated by `promptFilePath` (rejects absolute paths, `..`, URL/drive prefixes, control chars, and injection chars `< > \` " …`; blank → dropped). Used only as a prompt hint and to gate markdown/secret eligibility.

Guards: body capped at 32 KB (413), JSON-validated (400), `prefix`/`suffix` must be strings (400), invalid `filePath` (400). The server returns an **empty** prediction (no model call) for non-markdown paths, likely-secret paths, and a cursor inside a fenced code block. A client `AbortError` returns `{ prediction: "" }`.

**Error responses** — `{ "error": "<message>" }`:

| Condition | HTTP | `error` message |
|-----------|------|-----------------|
| Missing `GROQ_API_KEY` | 503 | Autocomplete is unavailable. Set GROQ_API_KEY. |
| Body > 32 KB | 413 | Request body too large. |
| Invalid JSON | 400 | Invalid JSON. |
| `prefix`/`suffix` not strings | 400 | prefix and suffix must be strings. |
| Invalid `filePath` | 400 | filePath must be a safe relative path. |

When all models fail, the answer is 200 with an empty `prediction`.

Config: `GROQ_API_KEY` + optional `AUTOCOMPLETE_MODELS` (comma-separated) / `AUTOCOMPLETE_MODEL` in `server/.env`. Business logic: [libs.md § autocomplete.ts](libs.md). Behavior spec: [../ui/workspace/editor-and-preview.md](../ui/workspace/editor-and-preview.md#inline-suggestions).

### UI State

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/ui-state/pinned-sessions?project=` | The pinned session names of a project, `string[]` |
| PUT | `/api/ui-state/pinned-sessions?project=` | `{ sessions: string[] }` — replace them, recompute the attention snapshot, and signal all clients. 204 |

### Browse

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/browse?prefix=` | `{ entries: [{ name, path, isGit }] }`: the visible subdirectories of a directory below `$HOME`. `~` is expanded. An unreadable directory gives no entries; a path outside `$HOME` gives 400 |

### Health

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/health` | Returns `{ ok: true }` |
| DELETE | `/api/requests/:id` | What became of the write with this `X-Request-Id`: `{ answer: { status, body } }`, when it has ended. If it did not arrive, it is refused from now on, and the result is `{ knownMs }`, how far back the server knows all writes |
| GET | `/api/version` | `{ notice }`: a sentence when the running app is not of the same release as the installed `yaco-app` or `yaco`, else `null`. It compares the `package.json` files on this computer, without a process or a network request. The page shows it as a toast (`ui/src/hooks/useVersionNotice.ts`) |

### WeChat

Gated by the `wechat` switch in `${YACO_HOME:-~/.yaco}/channels/enabled.json` (see [libs.md § channels/enabled.ts](libs.md#channelsenabledts)); off means no SDK boot. `WECHAT_CONVERSATION_WHITELIST` (optional, comma-separated) still comes from env.

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/wechat/status` | Returns `{ enabled, initialized, loggedIn, auth: { mode, whitelist, tofuBound }, login: { phase, qrAscii?, accountId?, error? } }`. Phase ∈ `idle`, `awaiting-qr`, `awaiting-scan`, `logged-in`, `failed`. |
| POST | `/api/wechat/enabled` | Body `{enabled}`. Persists the switch, then boots or shuts down the SDK connection. Off keeps credentials, so switching back on needs no QR; dropping the account is `/logout`. Off also **cancels any in-flight login** rather than refusing — see below. |
| POST | `/api/wechat/login` | Starts SDK QR-code login in the background (idempotent — concurrent calls reuse the in-flight flow). Returns the current `LoginState`. 400 when the channel is off. |
| POST | `/api/wechat/logout` | Drops a login that runs, stops the bot and deletes the account credentials. |

### WhatsApp

Gated by the `whatsapp` switch in `${YACO_HOME:-~/.yaco}/channels/enabled.json` (see [libs.md § channels/enabled.ts](libs.md#channelsenabledts)); off means the `whatsapp-web.js`/puppeteer module graph is never even loaded, not merely not booted (see [libs.md § whatsapp/](libs.md#whatsapp-gated-by-the-whatsapp-switch)). Optional env: `WHATSAPP_CHAT_JID` (lock to a single chat, overrides TOFU) and `WHATSAPP_CONVERSATION_WHITELIST` (comma-separated alternative).

The bot uses the user's own WhatsApp account via puppeteer-driven WhatsApp Web (no separate bot identity exists in WhatsApp). To prevent auto-replying to all the user's contacts, the listener filters `message_create` events down to **self-chat only** — TOFU binds the first chat the user types in (typically "Message yourself"); other chats are silently dropped.

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/whatsapp/status` | Returns `{ enabled, initialized, loggedIn, auth, login: { phase, qrAscii?, error?, boundChat?, ready, … } }`. Phase ∈ `idle`, `awaiting-qr`, `authenticating`, `ready`, `failed`, `disconnected`. |
| POST | `/api/whatsapp/enabled` | Body `{enabled}`. Persists the switch, then boots the client or shuts it down. **Off keeps the linked-device session on disk**, so switching back on reconnects with no QR — dropping the pairing is `/logout`. Off frees a headless Chrome (~450MB measured) charged to this server's cgroup. |
| POST | `/api/whatsapp/login` | Idempotent init; first call spawns the puppeteer client (`LocalAuth` persists session to `${YACO_HOME:-~/.yaco}/channels/whatsapp/session/`, so subsequent boots skip QR). 400 when the channel is off. |
| POST | `/api/whatsapp/logout` | Destroys the client + wipes the saved session dir + resets state. |
