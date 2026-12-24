# Security

Cross-cutting security controls for the workflow system.

## Owns

- Input validation rules for session names and file paths
- Origin validation for HTTP and WebSocket requests
- File access boundaries and write safety

## Does Not Own

- Authentication (none — single-user local app)
- Per-route authorization logic (see [backend/routes.md](backend/routes.md))

## Related Code

`server/src/index.ts`, `server/src/routes/files.ts`, `server/src/lib/session-names.ts`, `server/src/routes/git.ts`

## Session Name Validation

Session names must match `[a-zA-Z0-9_.-]+`. The regex is enforced at both the HTTP route layer and the WebSocket upgrade handler.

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

## Uploads

Images for chat messages are private files: folder `${YACO_HOME}/uploads` 0700, files 0600. The server makes each name (a random UUID and the extension of the type), and a request can name only such a file. The type comes from the content: PNG, JPEG, GIF or WebP, no SVG. An answer has `nosniff`. The body must be `application/octet-stream`, so a page of another origin needs a preflight, which fails. The limit is 10 MB for each image. The server deletes files older than 24 hours when it starts and each hour.

**Code path**: `server/src/lib/uploads.ts`, `server/src/routes/uploads.ts`

## Schedules

A schedule starts an agent with the rights of the user, so its routes have the origin rules of the other routes, and each write must have the JSON content type. A page of another origin then needs a preflight, which fails. The name, project, provider, prompt and cron text are validated, and the project again at each run. The file is private (0600).

**Code path**: `cli/src/lib/core/schedule/model.ts`, `server/src/routes/schedules.ts`

## CORS and Origin Validation

The server validates the `Origin` header on both HTTP requests and WebSocket upgrades. An `/api` request with a disallowed `Origin` gets 403 before it reaches a route; the CORS middleware adds the headers for an allowed one. A request without `Origin` passes: a CLI, a same-origin GET, and also a GET from an `<img>` of any page. So a GET route must have no side effect.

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

**Code path**: `server/src/lib/origin.ts` (`createOriginGuard`), `server/src/middleware/origin.ts`, wired in `server/src/index.ts`

## Git Command Safety

Git operations use `execFile` with argument arrays (no shell interpolation). Command injection via file paths or branch names is not possible. A ref that starts with `-` gets 400, because git would read it as an option.

**Code path**: `server/src/routes/git.ts`
