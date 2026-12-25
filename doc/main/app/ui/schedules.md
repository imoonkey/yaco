# Schedules

A schedule starts an agent session at set times. The session is a normal one: it shows in Sessions, and it notifies as others do, with one difference: its result is a quiet row in "Your turn", also when it ends at once, such as one that is not signed in. Only a question, a permission or a crash interrupts, until the user writes to the session.

## Owns

- The schedules dialog and its form
- When a schedule starts a session, and when it does not

## Does Not Own

- How a session starts (see [workspace/sessions-and-terminal.md](workspace/sessions-and-terminal.md))
- The `yaco schedule` command and the shared code (see [../../cli/schedule.md](../../cli/schedule.md))
- The endpoints (see [../backend/routes.md](../backend/routes.md#schedules))
- The files (see [../data-model/persistence.md](../data-model/persistence.md#yaco_homeschedulesjson-and-schedule-runs))

## Related Code

`cli/src/lib/core/schedule/`, `server/src/lib/scheduler.ts`, `server/src/routes/schedules.ts`, `ui/src/components/SchedulesDialog.tsx`, `ui/src/components/ScheduleForm.tsx`, `ui/src/lib/schedulePresets.ts`, `ui/src/hooks/useSchedules.ts`

## The Dialog

The clock icon in the header of the Projects panel opens it, on a desktop and on a phone. The list is for all projects. Agents make schedules with `yaco schedule`; an open dialog shows such a change at once, and a start of the CLI that failed after 30 seconds at most.

A row has the on/off switch, the name, the project, the agent, "same session" when all runs share one, the next time, the last run, the earlier runs (closed, up to 9, and more only while their sessions are open) and "Run now". The last run has a link to its session, or its error, and says when it started late. The link follows a rename. When the session is closed, there is no link; when its conversation is open in another session, the link leads there. A click on the name opens the form.

The form has presets (once, hourly, daily, weekdays, weekly) and a cron text for all other times. The presets are only in the form: the server stores one text, and a text that fits a preset opens as that preset.

## Times

- A cron text has 5 fields: minute, hour, day of month, month, day of week (0 and 7 are Sunday). A field is `*`, a number, a range, a step after `*` or a range, or a list. Names such as `MON` are not permitted. When both day fields are set, one that matches is enough.
- One time is a date with a time, `2027-01-31 09:00`, in the place of the cron text. After it the schedule stays in the list and says "Its time is over", with its last run or "Never ran", until the user deletes it or gives a new time.
- Times are in the time zone of the server computer. The dialog names the zone. The server sees a change of the zone in a minute, unless `TZ` is set.
- When the hour field names hours, each time runs one time in a day. A time that a clock change removes runs later by the change (02:30 runs at 03:30), and a time that it repeats runs the first time. One exception: a time that a change over midnight removes from the evening before (`America/Nuuk`) is not run.
- With `*` in the hour field, the runs follow the clock: a time that a clock change removes is not run, and a time that it repeats runs two times.

## New Session or the Same One

`session` says where a run works. `new` (the default, also for a schedule from before the setting): each run is a new session. `same`: all runs are in one conversation. Each prompt is then marked as a message of `yaco-schedule`, also the first one: Chat does not show it as text of the user, and it does not count as an answer of the user. A slash command has no mark, so Chat shows it as any command, but it does not count as the user either. A run does the first of these that is possible:

1. The session of the last run is idle: the prompt goes to it as a message. A session that the user renamed or wrote to stays the session of the schedule, and so does one in which the user opened the conversation.
2. The session is closed or crashed, or the computer started again: the conversation is opened again by its id, under the same name, with the prompt as its next message. A crashed row keeps its name until it is closed, so the new one then gets a number.
3. A new session, and the run says why: the agent or the project of the schedule changed, or the conversation is gone or does not open.

A session that works or asks skips the run, as for `new`. So does one whose terminal shows a dialog or unsent text: nothing is typed, and the row has the reason. "Run now" gives the reason as its error, and can be used again in the same minute.

The context grows with each run, and the agent compacts it as in each long session. The session of a `same` schedule is not closed by a run while the setting is `same`.

Two limits. A Codex session keeps the account of its start: after a change of the account, close it, and the next run opens the conversation with the new one. A `claude --resume` or `codex resume` outside tmux is not known to yaco, so a run can open the same conversation a second time.

## Rules of a Run

- A new session has the name `<schedule>-<MMDD>-<HHMM>` and starts in the root of the project.
- While the last run is `starting`, `processing` or `blocked`, a new run is skipped, and the row says so. An idle session does not block. "Run now" and `yaco schedule run` obey the same rule.
- One schedule starts at most one session in a minute, also after a restart.
- Just before a start, the schedule is read again: one that is deleted, turned off or moved to another time in the meantime does not start.
- Changes and claims hold one lock, and the dialog sends only the fields that the user changed. So changes of the dialog and of the CLI to different fields all stay, the last change of one field wins, and two servers or a "Run now" in the same minute start one session.
- Two schedules with the same name that start in the same second from two processes can both link to one of the two sessions.
- When the server is down or the computer sleeps at the time of a run, the run starts late, at most 12 hours after its time. One run stands for all the times of a schedule in the pause. "Run now" after such a time takes its place. A change of any schedule during the pause ends the look back at the minute of the change, because an earlier time can be that of another cron text.
- The same holds for a restart of the server during the starts of a minute: the next look takes those that did not start.
- A start that fails is not tried again.
- "Run now" also works for a schedule that is off.
- The sessions of the last 3 runs stay open. After each start, an older one that a schedule started and that is idle is closed, and its conversation stays in History. It stays open while it is open in a terminal, pinned, for a day after its end when the user read it, the parent of a session, has a question open (`yaco agent ask`, or the one of Codex that does not stop it), or has work in the background (only Claude tells this). One to which the user wrote is theirs and is never closed. A session that a `same` schedule opened again also stays after a change to `new`.
- A run that the usage limit stopped goes on by itself after the reset. So with `new` the next run closes it, and only one waits. With `same` the next run is skipped while the menu of the limit is open.
- The prompt has at most 8 KB, because it is part of one tmux command. A single quote counts as 4 bytes. A prompt cannot start with `-`: the agent CLI reads that as an option.
