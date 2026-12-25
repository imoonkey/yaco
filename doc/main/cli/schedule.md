# Schedule Subcommand

> Last updated: 2026-12-24 (new)

`yaco schedule` manages the agent sessions that start at set times. The behavior of a schedule and of its runs is in [../app/ui/schedules.md](../app/ui/schedules.md); this page has the command and the code that the CLI and the app share.

## Commands

| Command | What |
|---|---|
| `list` | The schedules of all projects: next time, last run with its session or error, time zone |
| `add <name> (--cron "<cron>" \| --at "<date> <time>") (--prompt <text> \| --file <path> \| --stdin)` | Create one. `--project` (default: the project of the cwd), `--provider` (default: `claude`), `--session new\|same` (default: `new`), `--off` |
| `set <name\|id>` | Change the given fields: the flags of `add`, `--name`, `--on`. The others stay |
| `rm <name\|id>` | Delete it and its last runs. Its sessions stay |
| `run <name\|id>` | Start it now, also when it is off |

- With `--json`, `list` answers `{timeZone, isServerRunning, schedules}`, and `add`, `set` and `run` answer `{timeZone, isServerRunning, schedule}`, with the next time. The fields of a schedule are those of [`GET /api/schedules`](../app/backend/routes.md#schedules). `rm` answers `{removed, schedule}`.
- Two schedules can have one name. A command for that name then changes nothing: `CONFLICT`, and the message has the ids.
- A schedule that is not valid is `INVALID`. `run` answers `CONFLICT` while the last run works, when the session of a `same` schedule takes no text, or when it started in this minute, and `IO` when the session does not start. The last run then has the error too.
- All commands work while the app server is down, but only the server starts a schedule at its time. `isServerRunning` is false, and the text output says so. The answer comes from the age of `schedule-runs/.tick`, so it can be wrong for 2 minutes after a crash.
- The CLI and the server each use the time zone of their own process. They differ only when `TZ` differs, or for a minute after a change of the zone.
- `--at "2027-01-31 09:00"` is one time. It goes into the field `cron`.
- `run --due <ISO time> --since <ISO time>` is for the timer of the server: it starts all schedules with a time after `--since` until `--due`, one after the other. Each look of the timer begins where the last complete one ended (`schedule-runs/.look`), so a pause needs no special case.

## Shared code

`cli/src/lib/core/schedule/`, with `yaco-cli/core/schedule` for the reads.

| File | What | Exported |
|---|---|---|
| `cron.ts` | Parses a cron text and finds the next and the last time | `dueTime` uses it |
| `model.ts` | The types, the validation, the read of `schedules.json` | yes |
| `view.ts` | The runs and the next time of each schedule, the tick file, the end of the last look | yes |
| `store.ts` | The writers, under the lock | no |
| `run.ts` | The claim of a minute, the rules of a run | no |
| `conversation.ts` | With `session: "same"`: finds the conversation of the last run, and goes on in it | no |
| `start.ts` | Starts the session through `yaco agent start`, with `--resume` for an old conversation | no |
| `send.ts` | Sends the prompt through `yaco agent send --scheduled` | no |
| `close.ts` | Which old session is in use, and the close through `yaco agent kill --if-unused` | no |

The app server reads in its process. It changes and starts through this command, as for tasks and projects: locks, writes and starts stay out of an export. -> See: [exports.md](exports.md), [read-path.md](read-path.md)

**The lock.** `schedules.json.lock.d`, the lock of the task core ([task.md](task.md#locking)), with a limit of 5 seconds. Each change of a schedule or of a run reads again under it and then replaces the file in one step, so of two changes at the same time both stay. A reader takes no lock.
