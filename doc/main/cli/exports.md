# Export Eligibility (`cli/package.json#exports`)

> What `yaco-cli` may publish for in-process use, and the audit that decides it.

Last updated: 2026-12-24 (`core/schedule`; prior: a chat page has the state of the session; prior: 2026-12-23 `core/agent/live-text`, the reply that is written now; prior: `core/agent/live`, what runs in a session; prior: `core/agent/prompts`, the open question of a session; prior: `core/agent/composer`, the skills and commands of a provider; prior: `core/agent/input-box`, the input box parser; prior: `core/agent/transcript`, the chat page read; prior: 2026-09-17 yaco-dir-layout: `core/paths` publishes the fixed-layout constants, `core/worktree`'s closure gains `paths/project.ts`; prior history-read-land) · Code: `cli/test/unit/export-audit.test.ts`, `cli/test/helpers/export-closure.ts`, `cli/test/bench/{history,summary}-stall.ts` · Parent: [README.md](README.md)

`app/server` imports all exported subpaths in process today —
`core/paths`, `core/task`, `core/agent`, `core/agent/composer`, `core/agent/input-box`, `core/agent/menu`, `core/agent/live`, `core/agent/live-text`, `core/agent/messages`,
`core/agent/prompts`, `core/agent/summaries`, `core/agent/transcript`, `core/agent/tmux-escape`,
`core/schedule`, `core/worktree`, and the `core/result` / `core/errors`
failure vocabulary that shared reads answer in. Each import is a piece of the
CLI running inside the app's event loop, under the app's lifetime — so what an
export may *contain* is a contract, not a preference. The six rules below come
from the `cli-node-sdk` design; the audit enforces them over each export's
**transitive production import closure**, and nothing is grandfathered.

Eligibility is necessary and not sufficient. A route also has to be a read
rather than a mutation, and it has to measure a starvation bound against the
subprocess route it replaces. The history read is the case that separates the
two: measured as it stood, the reader **failed** the bound, and only a rewritten
one — every provider scan capped at the window, every fan-out chunked — passed
it and was exported. The rule was never widened to admit the first answer.
-> See: [read-path.md](read-path.md)

```mermaid
flowchart LR
  M["package.json#exports<br/>development → src/**.ts"] --> W["closure walk<br/>(TypeScript compiler)"]
  W --> F["files reached"]
  W --> X["specifiers not followed"]
  F --> S["AST scan<br/>rules 1-3, 5"]
  M --> N["exported symbols<br/>(checker): names by<br/>origin file · error classes"]
```

## The rules

| # | Rule | How it is enforced |
|---|------|--------------------|
| 1 | Per-request state (repo root, session, deadline) is explicit; process-wide roots stay ambient only under the closed allowlist `YACO_HOME`, `HOME`, `YACO_AGENT_SESSIONS_DIR` | AST: every `process.env` read in the closure, by literal name. A fourth name fails; a read whose name is not a literal fails as well, since an audit that cannot see the name cannot bound the surface. `process.cwd()` likewise |
| 2 | No `process.exit`, no `process.exitCode`, no stdout/stderr ownership | AST, including `process["exit"]`, `globalThis.process`, and any reference to `process` outside a member access — `const runtime = process` hands every banned member a name the scan cannot follow |
| 3 | No polling loop, synchronous sleep, `execSync`, `execFileSync`, `spawnSync` | AST at the import site (on the *original* name, so an alias cannot hide one) and the call site. Polling means an unbounded loop or a loop that sleeps — **not** a loop of awaits, which is what rule 5 asks a chunked reader to be |
| 4 | Any subprocess, network request, lock or retry is asynchronous, caller-deadlined, abortable, cleaned up | Behavioural. Vacuous today, and kept so by the census and the mutation ban: no eligible closure contains any of those |
| 5 | Recursive or input-sized filesystem work is asynchronous; single bounded reads may stay synchronous | AST, failing closed: every `…Sync` name is unbounded unless it is on the bounded allowlist. One tracked debt — see below |
| 6 | One failure vocabulary: `CliError` / `Result` | Compiler: no export publishes a class extending `Error` other than `CliError` |

## The audit

`cli/test/unit/export-audit.test.ts` is the gate; `test/helpers/export-closure.ts`
is the walker. It uses the TypeScript compiler's parser and module resolver
rather than a regular expression, because the two shapes that decide the answer
are one AST node apart:

- **a re-export** (`export { runGit } from "./git.ts"`) is an edge with no
  `import` statement anywhere in the file — a regex misses it;
- **`import type … from`** is erased and is *not* an edge — counting it makes the
  audit cry wolf until someone turns it off.

An inline `import { type A } from "m"` *is* an edge: under
`verbatimModuleSyntax` it still emits `import {} from "m"`. A literal
`import("m")` is an edge too — laziness changes when a module loads, not
whether it ships. A computed dynamic specifier is unauditable and throws.

Four things are checked in per export, so any widening is a failing diff rather
than an invisible new edge:

| Pin | Catches |
|---|---|
| the file closure | a new module reachable from an export |
| the unwalked specifiers | a new package dependency inside an export closure (today: Node builtins, and `smol-toml` in `core/agent/composer` only, for the config of Codex) |
| the exported names, **grouped by the file each one comes from** and resolved through its alias chain (`public=origin` when the two differ) | `export { saveTasks as loadTasks }`, which leaves both the name and the file census intact — and a same-named writer added to a file the closure already contains, which leaves the name intact too |
| the exported error classes | a second failure vocabulary |

Excluded subsystems (tmux, reconciliation, lifecycle, usage, mutation,
synchronous sleep) are named by file and asserted unreachable — **and asserted
to exist**, so a rename cannot quietly empty the list. No closure reaches
`src/commands/**` or `src/main.ts` at all.

The last block of the test audits the auditor: the identical walker runs over
throwaway fixture trees built to contain each shape above, and its verdict on
each one is asserted. A gate whose failure has never been observed is not known
to work.

## What this cost the barrels

- **`core/worktree`** publishes `validateSlug`, `worktreePath`, `worktreeBranch`, `plantedRepositoryError`
  and nothing else. `git`, `create`, `merge`, `cleanup`, `pr` spawn git or gh
  synchronously and read `process.cwd()`; `cli/src/commands/worktree/*` imports
  those modules directly. `convention.ts` imports `WORKTREES_DIR` from
  `paths/project.ts`, so the pinned closure is `errors`, `paths/project`,
  `result`, `worktree/{convention,index,planted-repository,slug}` with externals `node:fs` +
  `node:path` (`resolveDocsDir` and `plantedRepositoryError` read the state of a few known
  paths — bounded reads under rule 5). -> See: [worktree.md](worktree.md#convention-export)
- **`core/schedule`** publishes the validation and the reads. The writers, the claim and
  the start (`store.ts`, `run.ts`, `start.ts`, `close.ts`) hold a lock or start a process.
  -> See: [schedule.md](schedule.md#shared-code)
- **`core/task`** publishes the model, the pure graph analysis and the read half
  of the store. The writers, the tasks-file lock, `archive.ts` and `link.ts` are
  gone from the barrel: task mutation is one authority — lock, repository gate,
  write — and half of it inside an app process is how two writers end up
  disagreeing about who owns the file. -> See: [task.md](task.md#files)
- **`DEFAULT_TASK_LOCK_TIMEOUT_MS`** lives in `task/model.ts`, not `lock.ts`, so
  `app/server` can have the number without the polling loop attached to it.
- **`YACO_TASK_LOCK_TIMEOUT_MS`** is read only at
  `cli/src/commands/task/lock-timeout.ts` and passed down as an explicit
  `AcquireOptions.timeoutMs`. -> See: [task.md](task.md#locking)
- **`core/paths`** publishes the runtime-home helpers (`yaco-home.ts`), the
  read of the registry (`project-registry.ts`), and the fixed project layout
  (`project.ts`: `PLAN_DIR`, `TASKS_DIR`, `WORKTREES_DIR`, `resolveDocsDir`) —
  no parser and no config reader. -> See: [paths.md](paths.md#files)

- **`core/agent/messages`** publishes one verb, `readMessageRows` — a per-subpath
  export rather than a widening of the `core/agent` barrel, because the barrel's
  pinned census is a file two other Phase-2 cutovers also have to edit. It
  publishes `messagesForProvider` as the *only* answer to which reader a provider
  uses: the TUI registry reaches tmux and the session lifecycle, so the read side
  keeps its own two-entry lookup and a test fails closed when a registered
  provider is missing from it. (`TuiProvider.messages` was that check's original
  subject and is now deleted — it was a shadow of this registry, and a provider
  that simply omitted the flag slipped past.) `validateName` rides along because
  an in-process caller resolves the handle itself and must reject exactly what
  `agent messages` rejects. Its closure has `providers/claude-chat-log.ts` and `claude-job.ts`, for the log
  of a conversation that Claude moved to its daemon.
  -> See: [providers.md](providers.md#message-inventory)

`followOutput` polls, so it is in `providers/follow.ts`, which no export reaches.

- **`core/agent/summaries`** publishes `readSessionSummaries` and the
  `summarizerForProvider` registry, on the same terms and for the same reason.
  Its closure is the shared provider-log path resolver, `providers/claude-chat-log.ts` for the log of a
  conversation that Claude moved to its daemon, the scan of a log for its label
  (`providers/log-label.ts`, shared with the history list), the label-collapsing
  rules (`providers/prompt-label.ts`, extracted so the history list and the
  summary read cannot drift, with `agent-message.ts` for the mark of a sender), and `providers/provider-home.ts` — one definition
  of `$HOME`-at-call-time, which retired three copies. It reaches neither
  `history.ts` nor `session-state.ts`,
  which is a mutation module: the sessions are explicit inputs.
  -> See: [providers.md](providers.md#session-summaries)

- **`core/agent/composer`** publishes `readComposer`, the shape of its answer and `readFrontMatter`. All
  its reads are asynchronous. It reads each `SKILL.md` in the roots of the provider:
  11 to 53 ms for 41 Claude and 89 Codex skills.
  -> See: [providers.md](providers.md#composer)

- **`core/agent/menu`** publishes `readMenu`, pure too: the caller gives the capture.
  -> See: [providers.md](providers.md#menus)
- **`core/agent/input-box`** publishes the input box parser. It is pure: the caller
  makes the pane capture, so a tmux process stays on the app's own async helper.
  -> See: [providers.md](providers.md#input-box)

- **`core/agent/live`** publishes `readLiveTurn` and the paths that its watch and its
  writer share. It reads one small folder, asynchronously: a file for each call that
  runs. The writer (`live-store.ts`) stays with the hooks.
  -> See: [state-contract.md](state-contract.md#running-tools)

- **`core/agent/live-text`** publishes the file of the live text and what opens and drops
  it. The reader writes here: the file is how it asks the hook for text. Each call is
  asynchronous and touches one file of at most about 1 MB.
  -> See: [state-contract.md](state-contract.md#live-text)

- **`core/agent/prompts`** publishes one verb, `readPromptView`, and its answer. It
  reads at most 32 small files and one list of results, asynchronously, and compares
  them with the pane capture of the caller. The writers (`prompt-store.ts`), the keys
  and the locks stay behind the CLI.
  -> See: [prompts.md](prompts.md#which-prompt)

- **`core/agent/transcript`** publishes `readChatPage`, the shape of
  its cursor, page and items, `readChatImage` and `readChatText` ([one record](providers.md#one-record)), `readSubagentSteps` (-> See: [providers.md](providers.md#subagents)), and `shownMode`, pure, for the mode in the footer of Claude. The first also reads the Claude settings, for the size of the
  context window, the `HEAD` of the checkout where the agent works, and the list of its
  background work, with at most 6 MB of the log around and after the time of that list. When the log of a Claude session is missing it reads
  two small files of Claude, for a [conversation in the background](state-contract.md#a-conversation-in-the-background). A poll also
  looks back for the working folder: 0.7 ms at p50, 22 ms at most over 36 live sessions. The record parsers (`providers/transcript-items.ts`)
  stay module exports. The read pages by byte offset, so its cost follows the page
  and not the log: at most 8 MB scanned (64 MB for a `large` page), or one larger record, for the page and the look
  for the state of the session together. What an item depends on is looked for up to 8 MB
  before that item. A record that the first scan left unfinished at its limit is read
  again there, so up to 8 MB can be read twice (13 ms more, measured with a record of
  13 MB). It has no subprocess
  route to compare with, so its bound is stated directly. `test/bench/transcript-bench.ts`,
  worst of 20 warm samples unless noted:

  | log | tail p50, cold cache (5 samples) | tail p50, warm | older page, max | empty poll p50 | longest event-loop stall |
  |---|---:|---:|---:|---:|---:|
  | Claude, 461 MB | 11.7 ms | 6.1 ms | 45.8 ms | 0.4 ms | 8.5 ms |
  | Codex, 340 MB | 37.8 ms | 13.3 ms | 33.4 ms | 0.8 ms | 21.2 ms |

  -> See: [providers.md](providers.md#chat-transcript)

- **`core/agent`** publishes the pure session projection, the provider catalog,
  the default session name, the notice limit (`clampNotice`, `NOTICE_MAX`), the width of a text (`displayWidth`), and one read. The catalog is the only part of the provider registry an
  in-process caller may hold — the adapters reach tmux, hook installation and the
  lifecycle — so the identity lives in `provider-catalog.ts` and the adapters
  spread it. The audit asserts both halves of "static metadata" directly: the
  module reaches **no specifier at all**, so it can call no filesystem API, and
  it reads no environment name.

  `readProjectHistory` is what put a filesystem and a database into this barrel,
  and its closure is the cost: `providers/history.ts` for the merge and the two
  bounded provider scans, `codex-thread-window.ts` for the judged query,
  `origin-read.ts` for the window's origin lookup, plus `prompt-label.ts`,
  `agent-message.ts` and `provider-home.ts` already shared with the summary read. It reaches neither
  `session-state.ts` — the live sessions are an explicit input — nor
  `providers/index.ts`, the TUI registry; the history readers keep their own
  two-entry lookup and a test fails closed when a registered provider is missing
  from it, the same shape `readMessageRows` and `readSessionSummaries` use.

  **The per-provider scans are deliberately not published.** Each takes its cap
  as an argument, so a published one would hand a server consumer a way to scan a
  whole provider home; the cap is an invariant of the composed read, not a
  parameter. `historyReaderForProvider` stays a module export for the
  completeness test and the benchmark control, and the barrel's pinned name list
  is what asserts it does not escape. Review caught it there, in the first round,
  after it had already passed the closure audit — an eligible file closure and an
  eligible *interface* are two different questions.
  -> See: [read-path.md](read-path.md#5--history-tab--readprojecthistory)

`core/paths` publishes the read of `projects.json` and no writer. A change takes a
lock (`core/project/registry.ts`), so the app server makes it through `yaco project`.

## The tracked debt, and how it was paid

Rule 5 shipped owing exactly one thing: `loadTaskStore` walked the task tree
with a synchronous recursive `readdir` while `app/server` called it in process.
It was pinned in `RULE_5_DEBT` as the **exact finding multiset**, not by file —
waiving the file would have hidden every further traversal added to it — and
the audit was written to fail the moment the list stopped matching.

Phase-2 cutover 1 paid it. `store.ts` now reads through `fs/promises`: the walk
is depth-first with one `readdir` per await, and the file set is read
`READ_CONCURRENCY` at a time. `RULE_5_DEBT` is empty, and "no violation in any
exported closure" passes with no rule-5 filter left to apply.

Depth-first is load-bearing rather than stylistic: it is what decides *which*
unreadable directory a broken tree names, and that message is in the CLI
envelope and the app's HTTP failure body.
-> See: [task.md](task.md#reading)

The empty list stays, because it is the shape of the check and not a waiver: a
new synchronous traversal in an exported closure fails the audit, and admitting
one means writing it down there with the task that retires it.

## The queries rule 5 has judged

Rule 5 admits a `node:sqlite` query only against a measured stall bound, because
`node:sqlite` is synchronous. Two have been put to that test, and both are now
admitted — but not on the same terms: the history query was **refused as first
written** and admitted only after the reader around it was rewritten, which is
the point of measuring at all.

### The admission, and its shape

`RULE_5_SQLITE` in the audit is the **opposite of `RULE_5_DEBT`**: a debt is owed
and has a task that retires it, an admission is permanent and has a measurement.
It holds two sites, and each carries its own `bench` field, because the two were
measured by two different harnesses and an admission nobody can re-run is a
waiver wearing its clothes:

| site | query | bound |
|---|---|---|
| `providers/codex-thread.ts` | `SELECT title, first_user_message FROM threads WHERE id = ?` — the summary read's per-session lookup, which it cannot drop (on the reference home `first_user_message` is empty for most recent threads, and `title` is the last-resort label) | 0.3 ms p50 **and** max, 40 warm samples, 11.1 MB / 2 297 rows |
| `providers/codex-thread-window.ts` | the history window's `… FROM threads WHERE (cwd = ? OR substr(cwd, 1, length(?)) = ?) AND archived = 0 AND source NOT LIKE '{"subagent"%' ORDER BY updated_at DESC, id ASC LIMIT ?` | 20.3–21.2 ms p50, worst of three runs 26.5 p95 / 38.7 max, 40 warm samples, 20.8 MB / 4 257 rows, 3 281 matching |

**The second one's `LIMIT` bounds what crosses into JavaScript, not what SQLite
examines**, and the probe is what settled that: Codex's composite `cwd` indexes
order by its *millisecond* columns while the read orders by the
second-resolution `updated_at`, whose own index carries neither `archived` nor
`cwd` — and a project is a *subtree* of cwds, which is a range over `cwd` rather
than the equality those composite indexes are keyed on. So the plan is a
`SEARCH … USING INDEX idx_threads_archived` followed by `USE TEMP B-TREE FOR
ORDER BY`. What the cap buys is the fan-out it feeds — one rollout tail-read per
returned row, 201 at most — and the bound above is on the whole statement
either way. The synthetic fixture had the opposite belief compiled into it, an
index named `…_updated_at_ms` that indexed `updated_at`, and so measured a plan
production does not run; it now carries Codex's real columns and index set.

What is admitted is **the code that was measured**. Adding `DatabaseSync` to
the walker's `BOUNDED_SYNC` list would have admitted `.all()` over a whole table
anywhere, invisibly — but so, it turned out, would any list of forbidden
constructs. Four versions of this check were written, and review found each one
incomplete:

| version | detects | does not detect |
|---|---|---|
| a text match | `.prepare(…).all()` | `const s = db.prepare(q); s.all()` |
| the callee name of a call | that | `s.all.bind(s)()`, a local binding shadowing `Promise` |
| property access | those | `const { all } = s`, `Reflect.get(s, "all")` |
| that plus a pinned import list | those | `(() => {}).constructor("… .all()")` |

The last row is why the approach was replaced rather than extended: every
function reaches `Function` through `.constructor`, and code inside a string is
not in the AST at all, so no list of names can be complete. In each case a
second, unbounded query ran while the audit reported exactly the admitted one.

So the admission carries two pins. `prepares` is the human-legible half — the
SQL a reader can hold against the measured bound. **`emitted` is the one that
means it: the JavaScript the module compiles to, checked in.** The audit asserts
the file still compiles to that, so any edit that changes the emitted program
fails — the cases above and the ones nobody has thought of alike, because none
of them is something the check has to recognize. Failing means re-judge and
re-measure, which is what should happen when the code carrying a measured stall
bound changes.

It is the **build** config's emit — `tsc -p tsconfig.build.json`, the compilation
that produces `dist/**.js` — because that is the JavaScript an installed consumer
loads, with relative specifiers rewritten to `.js`. Compiling with the typecheck
config instead would leave a change confined to `tsconfig.build.json` free to
alter the shipped program while the pin stayed green, and the audit asserts the
rewritten specifier so the emit is provably the build's.

Pinning the emit rather than a summary of the syntax tree is a correctness
decision. A tree summary has to enumerate which node properties matter, and
review found one a `forEachChild` walk cannot reach at all: `const` / `let` /
`using` / `await using` live in `VariableDeclarationList.flags` rather than in a
child token, so `const row = …` and `using row = …` summarized identically while
emitting different programs — the second throwing at runtime and costing the
read its database inputs. The compiler's own output has no such gap, and it
normalizes exactly the right things: comments and type annotations are gone, and
the formatting is the emitter's rather than the source's. The fixture is 22
lines of ordinary JavaScript, which is also what makes a change to it legible.

Nothing but a single-purpose module can live under that, which is why each
admitted query sits alone — `providers/codex-thread.ts` and
`providers/codex-thread-window.ts` — rather than inside the reader that uses it.
**An admitted module is necessarily tiny, and that module's existence and the
shape of the rule are one decision rather than two.** It is also why the two
queries did not merge into one module when the second arrived: any edit to
either would then be a re-judgement of both.

Each measurement is reproducible rather than asserted, and each prints the plan
it measured, which is the part worth reading:

```bash
node cli/test/bench/summary-stall.ts --sqlite-probe --home ~   # the point lookup
node cli/test/bench/history-stall.ts --sqlite-probe --home ~   # the window
```

### The query that was refused, and what it took to admit it

The history read (`yaco agent history`) was the first put to the test, and the
answer was not about the database.

`cli/test/bench/history-stall.ts` is the harness. It asks the design's question
— how long an *already-queued* piece of work waits because of a route — by
re-queuing a timer for as long as the route runs and taking the worst delay,
once per invocation, under concurrent background load. On a real provider home,
p95 starvation of an already-queued timer against route wall time:

| Route | p95 starvation | wall p50 |
|---|---:|---:|
| a child that prints an empty envelope — the spawn alone | 27.9 ms | 71 ms |
| subprocess — the retired route | 26.8 ms | 206 ms |
| the reader as it stood — **refused** | 64.5 ms | 122 ms |
| the reader that ships | **12.4 ms** | 119 ms |

Four things follow, and they are what a future rule-5 candidate should copy:

- **The database is not the main cost.** The `threads` query has the bound in the table
  above. The main cost is the per-row provider work it feeds — a 64 KB rollout tail per Codex
  row, a 16 KB head plus 64 KB tail per Claude log, ~22 MB of parsing a request.
  Measure the whole read, not the query.
- **`spawn()` is not free either.** A child that reads nothing accounts for
  essentially all of the subprocess route's starvation, and still costs 15.9 ms
  with the app's `ssh-add` discovery removed — `fork` with a loaded heap. "Keep
  the subprocess" is not automatically the safe side of a starvation comparison.
  Read it — and the bound itself — off `--routes spawn-noop,subprocess,in-process`:
  this harness's in-process routes grow the heap that every forked route then
  inherits, which moves the subprocess side of the comparison and not the
  in-process side. On the 10x fixture `subprocess` p95 is 91.7 ms with the
  controls interleaved and 29.8 ms without.
- **What failed the bound was the unbounded fan-out, not being in process.** The
  refused reader read every row a provider holds before applying the window. The
  one that ships caps each provider at the window and yields between chunks.
- **The two changes are not interchangeable, and only the control says which did
  what.** A control that removed *only* the cap starves less than what ships —
  a bigger scan yields more often — so the chunked yield is what bought the
  bound and the cap bought wall time, until ten times scale, where the cap buys
  both. The cutover was therefore measured against the *previous reader* as its
  control, and the harness keeps the cap-removed route as a second, narrower
  question. -> See: [read-path.md](read-path.md#5--history-tab--readprojecthistory)

The session-summary read repeated the lesson from the other side.
`summary-stall.ts` carries a `whole-file` control route — the previous reader's
shape through the same call mechanism — and it is what makes the harness
falsifiable: bounded 13–22 ms p95 against unbounded 174–590 ms and a subprocess
route at 27–39 ms. Had the two measured alike, no figure the harness printed
about the in-process route would have meant anything. Review then found the one
thing chunking does *not* bound — a single input-sized record, whose decode and
parse are one uninterruptible unit — so the reader caps a record at 4 MiB and
`--long-record` is the fixture that holds it to the same bound.

## Invariants

- An export's `types` and `default` conditions are the `rootDir: src` /
  `outDir: dist` image of the `development` source the audit walks. Otherwise a
  published consumer could load a module nothing audited.
- The ambient allowlist is three names. Widening it is a design change, and the
  audit asserts the list itself.

## -> See

- [README.md](README.md) — CLI documentation map
- [read-path.md](read-path.md) — which routes these exports actually serve in process, what each move measured, and how to roll one back
- [paths.md](paths.md) · [task.md](task.md) · [worktree.md](worktree.md) — the barrels this governs
- [../../dev/cli/workflow.md](../../dev/cli/workflow.md) — build, test, and the two artifacts
