# Schedules

A schedule starts an agent session at set times. The session is a normal one: it shows in Sessions, and it notifies as others do.

## Owns

- The schedules dialog and its form
- When a schedule starts a session, and when it does not

## Does Not Own

- How a session starts (see [workspace/sessions-and-terminal.md](workspace/sessions-and-terminal.md))
- The endpoints (see [../backend/routes.md](../backend/routes.md#schedules))
- The files (see [../data-model/persistence.md](../data-model/persistence.md#yaco_homeschedulesjson-and-schedule-runs))

## Related Code

`server/src/lib/cron.ts`, `server/src/lib/schedules.ts`, `server/src/lib/scheduler.ts`, `server/src/routes/schedules.ts`, `ui/src/components/SchedulesDialog.tsx`, `ui/src/components/ScheduleForm.tsx`, `ui/src/lib/schedulePresets.ts`, `ui/src/hooks/useSchedules.ts`

## The Dialog

The clock icon in the header of the Projects panel opens it, on a desktop and on a phone. The list is for all projects.

A row has the on/off switch, the name, the project, the agent, the next time, the last run and "Run now". The last run has a link to its session, or its error. The link follows a rename. When the session is closed, there is no link. A click on the name opens the form.

The form has presets (hourly, daily, weekdays, weekly) and a cron text for all other times. The presets are only in the form: the server stores one cron text, and a text that fits a preset opens as that preset.

## Times

- A cron text has 5 fields: minute, hour, day of month, month, day of week (0 and 7 are Sunday). A field is `*`, a number, a range, a step after `*` or a range, or a list. Names such as `MON` are not permitted. When both day fields are set, one that matches is enough.
- Times are in the time zone of the server computer. The dialog names the zone. After a change of the zone, restart the server.
- A time that a clock change removes is not run. A time that a clock change repeats runs two times.

## Rules of a Run

- The session has the name `<schedule>-<MMDD>-<HHMM>` and starts in the root of the project.
- While the last run is `starting`, `processing` or `blocked`, a new run is skipped, and the row says so. An idle session does not block. "Run now" obeys the same rule.
- One schedule starts at most one session in a minute, also after a restart.
- Just before a start, the server reads the schedule again: one that is deleted, turned off or moved to another time in the meantime does not start.
- Run one server for each `YACO_HOME`. A second one starts nothing twice in normal use, because the file of a run is the claim of its minute, but with an unlucky delay it can. When two servers change schedules at the same moment, one change can be lost.
- A run that is due while the server is down, or while the computer sleeps, is lost. A start that fails is not tried again.
- "Run now" also works for a schedule that is off.
- A run leaves its session open. The user closes it.
- The prompt has at most 8 KB, because it is part of one tmux command. A single quote counts as 4 bytes. A prompt cannot start with `-`: the agent CLI reads that as an option.
