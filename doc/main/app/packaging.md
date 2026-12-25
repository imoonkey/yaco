# Packaging

> How `app/` becomes `yaco-app` on npm: one bundle, the built UI inside it, native dependencies left outside.

Code: `app/server/scripts/build.mjs`, `app/server/package.json`, `app/ui/vite.config.ts` · Parent: [README.md](README.md)

| Package | Contents | Artifact |
|---|---|---|
| `yaco-cli` | CLI + the agent skills | esbuild command bundle + a `tsc` module emit -> See: [../cli/architecture.md](../cli/architecture.md) |
| `yaco-app` | `app/server` + the built UI | one esbuild bundle, `dist/yaco-app.mjs`, behind the `bin`, `bin/yaco-app.mjs` |

**Two packages, not one.** `yaco-cli` has one small runtime dependency. Merging
would make everyone running `yaco agent list` install `node-pty` and compile it
from source on Linux, plus ~40 MB of SDKs. The CLI's near-zero-dependency install
is its most valuable distribution property.

**Two, not three.** `app/ui` and `packages/codex-transcribe` stay `private` and are
never published: the UI ships as built files inside `yaco-app`, and
codex-transcribe is inlined into the bundle from source, through the
`development` condition its exports map declares.

codex-transcribe is nonetheless *versioned and packable*. It has a second
consumer outside this repository — the video-subtitles native messaging host —
which cannot be given a checkout, so `npm pack --workspace yaco-codex-transcribe`
produces a tarball of the built `dist` that installs into a clean project and
carries no path back here. `private: true` keeps `npm publish` refusing it while
`npm pack` still works, which is exactly the distribution shape wanted: a pinned
artifact a consumer vendors, not a registry entry. `test/pack.test.ts`
(`npm run test:pack --workspace yaco-codex-transcribe`) is the gate — it installs
the tarball into a temporary project outside this checkout and uses it from
there.

## The executable

`bin/yaco-app.mjs` checks the Node version, answers `--help` and `--version`, and
only then loads the bundle with a dynamic import. The bundle imports `node-pty`
while it loads, so where npm did not compile it (npm 12 on Linux without
`--allow-scripts=node-pty`) only this file can say what to do.

## The package root

`app/server/src/package-root.ts` holds one expression,
`fileURLToPath(new URL("../", import.meta.url))`, and it is correct in both
layouts the app runs in because the module sits one level below the package root
in each: `src/package-root.ts` under `tsx`, and inlined into `dist/yaco-app.mjs`
from an install. Bundling rewrites neither `import.meta.url` nor the `../` beside
it, so a source-relative asset path silently retargets the moment it is bundled —
which is why nothing else in `app/server` computes one. Same construction as the
CLI's `src/package-root.ts`; the constant cannot be shared, because each
package's root is its own.

The only asset resolved through it is the UI, at `<package-root>/ui`.
`app/ui`'s vite build writes **there**, not to `app/ui/dist`, so one path is
right from a checkout and from an install alike. A copy staged at pack time would
have been the alternative, and it cannot work: `vite build --watch` — the shape
the `yaco-ui-build` service runs — never reaches a `&&`-chained copy step.
-> See: [backend/server.md](backend/server.md#ui-serving) for what serves it.

## What is in the bundle and what is beside it

**A declared dependency is external; everything else is inlined.**
`scripts/build.mjs` reads the externals straight out of `package.json`, so the
manifest is not documentation — it is the build's only input for that decision.
`yaco-codex-transcribe` is inlined precisely *by not being a dependency*, which
is also the only correct published manifest, since it is not published.

Both ways of breaking that rule are silent in a checkout, where npm's hoisting
makes everything resolve either way: an undeclared import ships a copy of someone
else's library inside our bundle, and a declared-but-unimported package makes
every consumer install it for nothing. `test/manifest.test.ts` audits esbuild's
own metafile in both directions — the resolver is the only thing that knows what
actually entered the bundle — plus refuses the two routes the resolver cannot
follow: a non-literal `import(name)`, which survives into the bundle unresolved
and fails on a consumer's machine, and `require`/`createRequire`, which reaches a
package with no import statement to find.

## Optional dependencies

Optional here means "the install tolerates its absence", not "rarely wanted".
Each is loaded through a dynamic `import()` so a missing package degrades one
feature instead of stopping the server at load.

| Package | Why optional |
|---|---|
| `msedge-tts` | Ships `preinstall: npx only-allow pnpm`, which refuses under npm and **aborts `npm install --global` of anything requiring it**. Optional is the one classification npm tolerates that failure for. Absent, `/api/voice/speak` answers 502 and the browser speaks instead. Every 2.x has the gate. |
| `qrcode-terminal` | The WhatsApp QR render, and reachable only from that path. |

`whatsapp-web.js` is an optional **peer** (`peerDependenciesMeta`), because its puppeteer brings a
Chrome of 626 MB: npm installs an optional dependency, but not an optional peer. The manifest still
has its version range and makes it external. Beside a global `yaco-app`, `npm install -g` puts it
where the bundle finds it.

## Releasing

`yaco-cli` and `yaco-app` carry one shared version and release together; the
app depends on the CLI by published range, never by workspace `*`. `prepack`
cleans, builds the UI into `<package-root>/ui`, and bundles the server, so a
successful `npm pack` has also proved the build. `files` ships `bin`, `dist`, `ui` and
`LICENSE` — no sources.

1. Set the version in `cli/package.json` and `app/server/package.json`, and the range
   `"yaco-cli": "^<v>"` in the app (`^0.1.0` does not accept `0.2.0`;
   `test/manifest.test.ts` checks it). Run `npm install --package-lock-only`, add the release
   to `CHANGELOG.md`, commit, and wait for green CI.
2. Run `bash scripts/verify.sh`, and the integration test below.
3. Pack one time from the clean release commit, and publish these files. A publish from the
   folder builds first, which can take longer than a one-time code is valid.
   ```bash
   npm pack --pack-destination <dir> --workspace yaco-cli --workspace yaco-app
   ```
4. Try them: install both in one command, so that npm takes the CLI beside the app.
   ```bash
   npm install --global --prefix <empty dir> <dir>/yaco-cli-<v>.tgz <dir>/yaco-app-<v>.tgz
   ```
5. Publish the CLI first, because the app depends on it.
   ```bash
   npm publish <dir>/yaco-cli-<v>.tgz --otp <code>
   npm publish <dir>/yaco-app-<v>.tgz --otp <code>
   ```
6. Compare `npm view <package>@<v> dist.shasum` with `sha1sum` of each file.
7. Install both from the registry with an empty prefix and `HOME`. `yaco install` must end
   with exit 0, and `/api/health` of `yaco-app` with `{"ok":true}`. Only this shows that the
   app finds its CLI in the registry.
8. Tag the release commit (`git tag -a v<v>`), push the tag, and make the GitHub release.
9. For a security fix, name it in the release notes, without how the fault is used, and run
   `npm deprecate <package>@"<<v>" "<reason>"` for the old versions.

A version number cannot be used again: a bad release gets `npm deprecate` and a new patch
version.

`cd app/server && npm run test:integration` is that whole sequence as a test: it
packs, installs into a clean prefix under an isolated HOME, and fetches the UI
over HTTP from a directory with no checkout above it. It is not part of
`scripts/verify.sh` — a clean-prefix install compiles `node-pty` from source —
so run it when packaging, dependencies, or the served UI change.

## Invariants

- Nothing in `app/server` resolves an asset relative to a source file; the only
  package-relative expression is `src/package-root.ts`.
- Every package the bundle leaves external is declared, and every declared
  package is imported — enforced against esbuild's metafile, not against a grep.
- `node-pty` keeps its own install behavior: prebuilt on macOS/Windows, compiled
  on Linux, which is why the README's `build-essential` note stands.
  Its npm package has the macOS `spawn-helper` without the executable bit; the
  server sets that bit at each start (`src/lib/spawn-helper.ts`).

## -> See

- [README.md](README.md) — app documentation map
- [backend/server.md](backend/server.md#ui-serving) — how the served build is negotiated and cached
- [../../dev/app/workflow.md](../../dev/app/workflow.md#build) — building and running it locally
- [../cli/architecture.md](../cli/architecture.md) — the CLI's own artifacts
