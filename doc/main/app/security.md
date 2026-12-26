# Security

Cross-cutting security controls for the workflow system.

## Owns

- Settings files and listen address
- Input validation rules for session names and file paths
- Origin and host validation for HTTP and WebSocket requests
- Sanitizing of HTML in the page
- Permissions of the state folder
- File access boundaries and write safety

## Does Not Own

- Authentication (none — single-user local app)
- Per-route authorization logic (see [backend/routes.md](backend/routes.md))

## Related Code

`server/src/index.ts`, `server/src/routes/files.ts`, `server/src/lib/session-names.ts`, `server/src/routes/git.ts`

## Session Name Validation

Session names must match `[a-zA-Z0-9_.-]+` and not start with `-`, which a command reads as an option. The regex is enforced at both the HTTP route layer and the WebSocket upgrade handler.

**Code path**: `server/src/lib/session-names.ts`, `server/src/index.ts`

## Path Traversal Protection

All file operations validate that the requested path (before symlink resolution) stays inside the project root, blocking `../../` traversal in request parameters. Symlinked directories within the project tree are allowed to point outside the project — only the request path is validated, not the resolved symlink target. This enables projects with symlinked `doc/` subdirectories while still preventing path injection.

Delete, rename and move act on the directory entry: for a symlink that is the link, never its target.

**Code path**: `server/src/routes/files.ts` (`resolveAndValidate`, `resolveEntry`)

## File Write Safety

Task writes are serialized by the `yaco task` store lock (`saveTaskStore`). Runtime event writes use append-only NDJSON (`eventsLog.appendEvent`) with per-file in-process serialization, and the FIFO trim rewrites a log only under that same lock, by rename; there is no read-modify-write cycle against repo-local progress files.

The file content endpoint (`PUT /api/files/:project/content`) validates the target path but does not restrict by file extension. Saves of one file run one after the other (`withKeyedLock`), so two saves with the same `baseRevision` cannot both pass the check.

`GET /api/files/:project/raw` sends an SVG with `Content-Security-Policy: sandbox`. An SVG that opens as a page can run scripts, and the sandbox stops them.

**Code path**: `server/src/lib/keyed-lock.ts`, `server/src/lib/eventsLog.ts`, `server/src/routes/files.ts`

## HTML in the Page

Text of a file, an agent or a diagram that becomes HTML goes through `sanitizeHtml` directly before it enters the page: the Markdown preview, the chat and the Mermaid diagrams. It drops scripts, event handlers, `javascript:` and `data:` links, frames, forms, and popover and command attributes, and in documents also styles and `name`. A `target` always gets `rel="noopener noreferrer"`, and the preview opens each link itself, in a new tab. The HTML file preview does not use it: it runs in a sandboxed frame with an origin of its own. All other text goes through React or CodeMirror, which escape it. The only other HTML is the set of file icons that ships with the app.

**Code path**: `ui/src/lib/sanitizeHtml.ts`

## State Folder

`${YACO_HOME}` holds logins, notices and what agents wrote. `ensureYacoHome` makes it 0700, also when it was open before. The server calls it when it starts, the CLI when it installs the agent wrapper or changes the project registry.

**Code path**: `cli/src/lib/core/paths/project-registry.ts`

## Uploads

Images for chat messages are private files: folder `${YACO_HOME}/uploads` 0700, files 0600. The server makes each name (a random UUID and the extension of the type), and a request can name only such a file. The type comes from the content: PNG, JPEG, GIF or WebP, no SVG. An answer has `nosniff`. The body must be `application/octet-stream`, so a page of another origin needs a preflight, which fails. The limit is 10 MB for each image. The server deletes files older than 24 hours when it starts and each hour. Any other file goes to `uploads/files/<uuid>/` below a plain form of its own name, which no request can read back: only its path is returned, for the agent.

**Code path**: `server/src/lib/uploads.ts`, `server/src/routes/uploads.ts`

## Schedules

A schedule starts an agent with the rights of the user, so its routes have the origin rules of the other routes, and each write must have the JSON content type. A page of another origin then needs a preflight, which fails. The name, project, provider, prompt and cron text are validated, and the project again at each run. The file is private (0600).

**Code path**: `cli/src/lib/core/schedule/model.ts`, `server/src/routes/schedules.ts`

## Settings Files

The server reads `${YACO_HOME}/.env`, and in a clone `app/server/.env` before it; the environment wins over both. It never reads the `.env` of the folder in which it starts: that folder can be a repository of somebody else, and a setting such as `YACO_PATH` names a program. When that file has a `YACO_`, `WORKFLOW_`, `WECHAT_` or `WHATSAPP_` name that is not set, the start ends with an error; for a `GROQ_`, `VOICE_` or `AUTOCOMPLETE_` name it logs a warning. Then the server changes to the folder `/`, because packages and programs that it starts also look for a configuration in the current folder.

**Code path**: `server/src/lib/env.ts`

## Files of a Repository

The rules of a `.gitignore` run in the event loop. So it counts only as a regular file of at most 32 KB, and a rule with more than 1,000 characters, four runs of `*`, three outside of `**` folders, or two in one name, is left out. A path is tested to a depth of 64 folders. When the tests need more than 0.5 s and 1 ms each, or a rule fails, the file is not used any more, with a line in the log. git itself still obeys all rules. The file index takes at most 100,000 files from linked folders.

**Code path**: `server/src/lib/gitignore.ts`, `server/src/lib/search-index.ts`

## Listen Address

There is no login: whoever reaches the port has a shell with the rights of the user. The server listens on all interfaces by default. `YACO_LISTEN_ADDRESS` limits it to one IP address.

The recommended setup behind a proxy on the same computer (`tailscale serve`, nginx, Caddy) is `YACO_LISTEN_ADDRESS=127.0.0.1` in the environment of the server or in a [settings file](#settings-files), and the name of the proxy in `YACO_ALLOWED_HOSTNAMES`. Then other computers reach the app only through the proxy. Other users of this computer still reach the port.

- `127.0.0.1` is always there. The address of a VPN is not there before the VPN runs, and a server that starts first ends with an error.
- The first line of the log says `(all interfaces)` when the variable is not set.
- A name, an address with a port, or an address that this computer does not have is an error with the name of the variable. The server never listens on another address instead.
- The Vite dev server proxies the API and listens on the same address, but on `127.0.0.1` when the variable is not set. A page in a browser on this computer still reaches it, so keep Vite up to date.
- The CLI and the hooks do not use the port: they work through files and tmux.

**Code path**: `server/src/index.ts`, `ui/vite.config.ts`

## CORS and Origin Validation

The server validates the `Origin` header on both HTTP requests and WebSocket upgrades. An `/api` request with a disallowed `Origin` gets 403 before it reaches a route; the CORS middleware adds the headers for an allowed one. A request without `Origin` passes: a CLI and a same-origin GET. A browser sends `Sec-Fetch-Site` only to `localhost` and over HTTPS, so a GET route must have no side effect.

When `WORKFLOW_CORS_ORIGINS` is set, only those explicit origins are allowed. When unset, the server allows:

- `localhost` and `127.*` loopback addresses
- `::1` (IPv6 loopback)
- `.local` mDNS hostnames
- Private LAN ranges: `10.*`, `172.16-31.*`, `192.168.*`, `169.254.*`
- Anything listed in `YACO_ALLOWED_HOSTNAMES`

No deployment-specific hostname is compiled in. To reach the app under a LAN or tailnet name, set `YACO_ALLOWED_HOSTNAMES` to a comma-separated list of hostnames; an entry with a leading dot allows the subdomains of a domain (`.example.ts.net` allows `desktop.example.ts.net`). The same variable and syntax widen the Vite dev server's `allowedHosts`, so one value configures both processes.

Two deliberate narrowings guard that syntax:

- A leading-dot entry must name a domain. A bare `.` is dropped with a warning, since it would otherwise match any hostname a browser writes with the DNS root dot (`evil.example.`) and open the allowlist to the public internet.
- A leading-dot entry does **not** allow the bare domain, only names under it. Vite is wider here and admits the domain itself; this guard cannot be, because the shipped `.local` default would then trust a single-label `local` origin nobody configured. The practical difference is that a UI served by the dev server at a bare domain would still fail the API and WebSocket origin checks.

The server also validates the `Host` header of each request and upgrade, because a page can point a name of its own at this computer, and its requests are then same-origin. An IP address, `localhost`, a `.local` name, an entry of `YACO_ALLOWED_HOSTNAMES` and the host of an entry of `WORKFLOW_CORS_ORIGINS` are allowed. The page of an IP address is an allowed origin when the request goes to that same address and `WORKFLOW_CORS_ORIGINS` is unset. Each other name gets 403 with a text that names the variable. A reverse proxy must send an allowed name or its own address as `Host`.

An `/api` request with `Sec-Fetch-Site: cross-site` and no `Origin` also gets 403: it is an `<img>`, a script or a link of another site. Each answer has `X-Frame-Options: SAMEORIGIN` and `X-Content-Type-Options: nosniff`.

**Code path**: `server/src/lib/origin.ts` (`createRequestGuard`), `server/src/middleware/origin.ts`, wired in `server/src/index.ts`

## Git Command Safety

Git operations use `execFile` with argument arrays (no shell interpolation). Command injection via file paths or branch names is not possible. A ref that starts with `-` gets 400, because git would read it as an option. Before each git command in a project, the server (`readGit`) and `yaco` (`runGit`) look where git looks: from the folder up to the first `.git`. A folder on the way that only has the layout of a git directory stops the command (`plantedRepositoryError`), because git would obey the config in it. The command also has `safe.bareRepository=explicit`, the same check in git 2.38 and newer. A bare repository is thus no project; a linked worktree of one is.

**Code path**: `cli/src/lib/core/worktree/planted-repository.ts`, `server/src/lib/read-git.ts`, `server/src/routes/git.ts`
