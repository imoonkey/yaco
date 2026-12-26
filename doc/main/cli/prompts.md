# Prompts: what an agent asks, and the answer from outside

> The question or permission request that an agent has open: the records of the hooks, the parser that compares them with the screen, and `yaco agent answer`.

Last updated: 2026-12-24 · Code: `cli/src/lib/core/agent/{prompts,prompt-store,prompt-view,prompt-read,asking-screen}.ts`, `providers/{dialog,permission,plan,plan-menu,screen-text,dialog-keys,question-response}.ts`, `commands/agent/answer.ts` · Parent: [README.md](README.md)

The state file says that a session is `blocked`. It does not say on what: with two agents that ask at once, it has the last hook and the screen shows the first. So an answer needs both: the **record** has the full text, and only the **screen** says which prompt is open.

```mermaid
flowchart LR
  H["hooks"] -->|"event table"| R["prompts/&lt;handle&gt;/&lt;agent&gt;.json"]
  R --> M{"matchPrompt:<br/>exactly one record<br/>is on the screen"}
  S["capture of the visible pane"] -->|readDialog| M
  M --> V["readPromptView<br/>(app server and agent status)"]
  M --> A["yaco agent answer<br/>(before each key)"]
```

## Question tools

| Provider | Tool | When | What the terminal shows | Status | Answer |
|---|---|---|---|---|---|
| Claude | `AskUserQuestion` | always | a dialog | `blocked(question)` | `yaco agent answer` |
| Codex | `request_user_input` | only with the feature `default_mode_request_user_input`, which is off by default (0.180.0) | a dialog, for 2 minutes | `blocked(question)` | `yaco agent answer` |
| Codex | `request_user_input_async` | by default, and in Plan mode | a line "? 1 question" above the open input box, until the turn ends | `processing` | any message: `yaco agent send` |

The rest of this document is about the dialogs. A question of the last kind has no record: it is in the transcript ([providers.md](providers.md#chat-transcript)) and in `turn.question` of the [state](state-contract.md#turns-turn--pastturns). Live, with 0.180.0: only the label, or free text, answers one question; one message with each question and its answer settles all questions of a call, and the agent asks again for one that is missing.

## Records

`${YACO_HOME}/prompts/<handle>/`, folder 0700 and files 0600, because a command can hold a secret: `_main.json` for the main agent, `<agent_id>.json` for a subagent, `_unknown.json` for an id that is no file name (Terminal only), and `_results.json`. A record has a random `id`, the `createdAt` of its session, the tool, the input (up to 64 KB) and `open`. An agent has one prompt at a time.

| Event of an agent | Effect on its record |
|---|---|
| `PreToolUse` | a new record; `open` only for a question tool |
| `PermissionRequest` of a question tool | none: its `PreToolUse` opened the record |
| `PermissionRequest` of the same call (tool, and `command` or the whole input) | `open`, with the input of this event |
| `PreToolUse` or `PermissionRequest` of another call while one is open | a **marker**: open, for Terminal only, and no hook of a call removes it |
| `PermissionRequest` with no record of its call | a marker that is `early`: a `PreToolUse` of that tool with exactly the same input makes a normal record of it, and the hook of another call, or the end of any, an ordinary marker |
| `PostToolUse`, `PostToolUseFailure` | removed when the `tool_use_id` is equal |
| `Stop` of a Codex turn that wrote a plan | `open`, with the [plan](#the-plan-of-codex) |
| `UserPromptSubmit`, `Stop`, `StopFailure` of the main agent | its record is removed; a `Stop` that waited while a new call came does nothing |
| `SessionStart` that the session accepts | all are removed |

An open record keeps the session `blocked`, with the reason and notice of the oldest one, whatever the other agents do. A denial in the terminal sends no hook, nor does the refusal by Claude itself: with permissions bypassed it still asks about an `rm` that it cannot check, and refuses it after 2 minutes. When the next `PreToolUse` finds an open input box in two looks and only requests older than 15 s, they are over (`refusedRequests`). Else its record goes at the end of the turn, or when reconcile sees an open input box in two looks (a `blocked` state older than 15 s).

Records and state change together under the [state lock](state-contract.md#state-lock). `kill`, a crash and `start` delete the folder, a rename moves it, and `list --reconcile` removes the folder of a session that is gone.

Claude does not wait for its hooks. In 2 of 10 recorded permissions the `PermissionRequest` came first; that is what `early` is for. Hooks of two calls in the wrong order leave a marker: then the prompt needs Terminal, but no key goes to a wrong dialog.

## Dialogs

`readDialog(screen, provider)` reads the question dialogs of Claude Code and Codex. It is strict: every line from the title to the footer must fit the grammar, and the footer must be the last thing on the pane. A TUI that changes its words turns the feature off. Recorded screens: `cli/test/fixtures/screens/dialog/`.

| | Claude Code 2.1.357 | Codex 0.180.0 |
|---|---|---|
| Kinds | single and multi select | single select |
| Several questions | tabs, then a review; the tabs wrap on a narrow pane | "Question 2/3 (2 unanswered)", no review |
| Above the title | the path of the plan, in plan mode | nothing |
| Own text | the last row, "Type something else" | "None of the above", then Tab opens a note |
| Last key | "enter to select / submit / confirm" | "enter to submit answer", or "submit all" for the last of several |
| Without an answer | waits | goes on after 2 minutes; the title counts the last one down, cut off on a narrow pane |

Text is compared row by row, in display columns: a Chinese character or an emoji takes two. Only at the end of a row that has no room can the TUI have dropped one space, moved it to the next row, or cut a word. The comparison covers the question, all labels and descriptions, the headers and single or multi select.

**The pane beside a dialog.** On a wide terminal Claude 2.1.358 shows the changed files in a pane on the right, with an edge `│` in each row. The two readers of its dialogs cut the rows there (`withoutSidePane` in `screen-text.ts`), from the last row up to the first that has another `│`. They count no columns: a command could move such a count to a place inside its own text. So a dialog with a `│` in its text is still for Terminal, and so is one beside `/btw`, which has the keys. Codex and the other readers of the screen see it whole.

## Permissions

`readPermission(screen, provider)` reads the permission dialogs, as strictly, and `showsPermission` compares one with the request of a record. A key here lets a command run, so each doubt goes to Terminal.

| | Claude Code 2.1.357 | Codex 0.180.0 |
|---|---|---|
| Command | "Bash command", with the description of the call or "Run shell command" | "Would you like to run the following command?", with the reason and `Environment: local` |
| File | a new file, or an edit | its path; the text above shows the first 3 changed lines and their number |
| Subagent | "from the `<type>` agent", equal to that of the record | a "Thread" line; it does not give the type |
| Row that allows once | exactly "Yes" | exactly "Yes, proceed (y)" |

- The whole command and its description must be equal, space by space. When the pane is too small, the TUI hides a part and the dialog does not match.
- An edit matches when the old text is at one place only in the shown old side, and that side with the new text in its place is the shown new side. A line that wraps is joined again: Claude cuts it where the pane ends. The line break at the end of a file counts, too.
- Each row between the first and the last must start with "Yes, and", and in Codex must not name `(y)` or `(esc)`. Those rows get no key. The title of Codex must be there once: a command can have the words of a dialog in it.
- Claude puts a bar before a text that has several rows when the dialog opens. A wrap without a bar, after the terminal became narrow, is not taken for a line break.
- The dialog of a patch of Codex names the files and not the change. So the request matches only when its files are the same and the line above the dialog, such as "Edited 2 files (+2 -0)", names them and has the number of their lines. A patch that moves or deletes a file needs Terminal. The view has `patch` for each one, to read.
- The view has `background` and `timeoutMs` of the call, and Chat shows them: the dialog does not.
- A warning of Claude between the command and the question ("A variable in this command can't be checked before it runs") is not compared. The view gives it as `note`, and Chat shows it.
- `permissionOf` gives the request of a call. It gives none, so the prompt needs Terminal, for each other tool, for an input field that is not known, for `replace_all`, for another sandbox of Codex, and for text with a character that does not show, a tab, a space that is not the plain one, or a space or blank line that the screen drops.

### Plans

The plan of Claude (`ExitPlanMode`) is a permission of the kind `plan`. `readPlan` reads its dialog (`plan.ts`, recorded with 2.1.358): "Ready to code?", the plan, "Would you like to proceed?", the rows that approve, a row for a text, and a footer with the end of the path of the plan file.

- **Allow** takes the row "Yes, manually approve edits", with its number.
- **Allow with a `row`** takes the row above it, which lets the edits run: `{"decision": "allow", "row": "Yes, and use auto mode"}`. The view names it in `otherApproval` only when it is the one row above and its words are one of the three that were recorded: "Yes, and use auto mode", "Yes, auto-accept edits" (with auto mode off) and "Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this session". The screen must still show the same words. Its key is `1`. It is for the user only: an agent gets a `CONFLICT`, also the parent, and `answers.jsonl` keeps the row.
- **Deny** is Escape and ends the turn. **Deny with a `text`** goes down to the last row, pastes the text line by line and presses Enter: the agent changes its plan, and the turn goes on. An empty line in the text is dropped.
- When the cursor is in the last row, or a text is there, somebody began to answer.
- The file name must be that of the record, and the rows that the pane shows must be a part of its plan. The part that the pane hides is not compared. In the classic renderer a low pane hides the start. In the fullscreen renderer the plan scrolls in a window of its own, below a line of `▔`, and an arrow in the last column, ↑ or ↓, says what is hidden: the rows must be the start of the plan, where the dialog opens, or its end. A middle part needs Terminal. The last row can stop inside a line of the plan only where that row is full. Only letters and digits are compared, because the TUI draws Markdown: it drops marks, and gives nested lists letters. A table with a frame is not compared. Markdown that is drawn in another way needs Terminal.
- `yaco agent ask-parent` refuses a plan: it is for the user.

### The plan of Codex

Codex asks after the turn: "Implement this plan?" is a menu of its TUI, with no call and no hook of its own. So the `Stop` hook looks in the log for a `Plan` item of this turn, which Codex writes before it runs the hook. With one, the session becomes `blocked(permission)` in place of `idle`, with a record of the tool `Plan`: a permission of the kind `plan` with no `path`.

- `planMenuOpen` (`plan-menu.ts`, recorded with 0.180.0) reads the whole menu: title, three rows with their descriptions or without (a narrow pane has none), and the footer as the last line of the pane. The menu does not show the plan, so only the record says which one it is.
- **Allow** is the key `1`, "Yes, implement this plan". The proof is the next prompt, or the open input box. **Deny** is Escape: Codex stays in Plan mode, the session is `idle`, and the next message can change the plan. The menu takes no `text` and no `row`: "clear context and implement" is for Terminal.
- The record ends with the next prompt, tool call or manual `/compact`. A second `Stop` of the same turn, which a hook of the user made go on, keeps it when the plan is the same, and else opens a new one.
- When somebody closes the menu in the terminal, no hook tells it. A reconcile at least 15 s after the last write finds the open input box, and the session is `idle` with `idleReason: "interrupted"`. The same repairs the block when Codex opened no menu, because another dialog was open or a message waited in its queue. While another dialog hides the input box, or the log shows that the same turn goes on, the block stays. A usage limit or an error in the log keeps its own reason.
- A plain `yaco agent send` is refused, from anybody: the menu ignores the text, and the Enter would start the work.
- The hook looks for the plan in the last 256 KB of the log. A turn that logs more than that after its plan is `idle`, as is one whose hook was lost. Then Chat refuses a message, because the input box is not open.

### Requests that Codex reviews itself

With `approvals_reviewer: "auto_review"` and the policy `on-request`, a second model decides the requests of Codex, and no dialog opens. Codex runs the `PermissionRequest` hook before that, too. So the hook looks for the `turn_context` of the turn in the last 8 MB of the log: with both the session stays `processing`, and there is no record and no notification. A turn that is not found there, and a tool of an MCP server, which can have a reviewer of its own, count as for the user. The setting is the default for `-a on-request -s workspace-write` with the login of OpenAI (0.180.0); with `--yolo` nothing asks. If a dialog opens in spite of it (the user changed `/permissions` during the turn, a rule), it is one [without a hook](#a-dialog-without-a-hook).

### A dialog without a hook

A hook can be lost: `yaco` was missing in an install, or the process was killed. So a stale `processing` session (no write for 15 s) whose screen shows a dialog becomes `blocked`, with the reason and, when a reader above knows it, the text (`asking-screen.ts`). It has no record: the answer is for Terminal.

- The capture is only for a session that can be at a dialog (`mayAsk`): its pane had no output for 5 s, or its title starts with "[ ! ] Action Required", which Codex blinks. An agent that works draws its time each second. Both facts come with the one `list-panes` call of a reconcile.
- A question is what `readDialog` reads. For a permission, `asksPermission` looks at the end of the dialog only, so it is for any tool: the row that allows once, the row that denies, only "Yes, and" rows between them, and the footer as the last thing on the pane. An open input box says that there is no dialog.
- A state that a hook wrote in the meantime stays. A `PermissionRequest` that comes later keeps the edge, so there is no second notification. The hooks of a subagent that works do not end the block.
- The session goes on as after any other block: with the next hook of the main agent, or when two looks show an open input box.
- Not found: the plan approval, "Submit with unanswered questions?" of Codex, the permission of an MCP server in Codex, the question of Claude in auto mode when its safety check cannot run (`No` first, no numbers), a dialog behind which a subagent still draws, and a session that is `idle` while a background agent asks.

## Which prompt

`matchPrompt` gives the one open record that the screen shows. It gives none, with a reason, when a record is for Terminal only, a file cannot be read, there are more than 32 files, or two records look equal. With several open records it also gives none when one of them cannot be compared (`permissionOf` or `questionsOf` has nothing): its dialog can look like that of another. A permission also needs that no other open request `couldShow` in this dialog: that check ignores all spaces and where a text stands, and of a file it takes only the name. So two requests that a wrap, or a command with the words of a dialog in it, makes look alike get no key. A question of a subagent also stays in Terminal: how a TUI names the asker was never seen. So do several questions with the same key: Claude reports the answers by the text of the question, Codex by its id. So does a Codex question with less than 3 s left, or with a countdown that a narrow pane cuts off: Codex would close it itself, and the last key would go to what comes next.

Claude can hide an open dialog (`hidden-dialog.ts`): its user reads further up in the fullscreen renderer ("Waiting for your answer"), or opened the transcript with ctrl+o ("dialog waiting"). Then the reason says what to do in the terminal, the next poll finds the dialog, and a plain `yaco agent send` is refused: the text would be lost, or stay in the dialog without its Enter. For the scrolled one the view has `isScrolledUp`, and Chat a button that sends `show`: one Ctrl+End, only while the screen says that it is scrolled up. Checked live: in a permission, a question and a plan that key moves no row, no cursor and no text.

`readPromptView` is the exported read for `GET /api/sessions/:handle/prompt`, and gives `prompt` in `yaco agent status <name> --json`. It uses the same function, so Chat offers only what the command accepts. `agentId`, from the name of the record file, leads Chat to the transcript of the subagent that asks.

## Answer

```
yaco agent answer <name> --stdin --json
{ "id": "…", "answers": [{ "options": [0, 2], "text": "…" }] }
{ "id": "…", "decision": "allow" }
{ "id": "…", "decision": "deny", "text": "…" }
{ "id": "…", "show": true }
```

A permission request takes `allow` (once) or `deny`. There is no "always allow". Only a [plan](#plans) takes a `text` (with `deny`) or a `row` (with `allow`).

One answer for each question: option indexes, and up to 500 characters of text with no hidden characters. A single select takes one option **or** a text. The command holds the send lock from start to end, so no send, Stop or second answer comes between.

1. A result for this id exists: give that, with no key.
2. Two looks, 300 ms apart: the record has this id, is the only match, and nobody began to answer.
3. One key for each round. `nextKey` decides it from a fresh look, it goes out at most 100 ms after that look (when to load a text takes longer, the command looks again), and the screen must then show its effect within 1 s. A question that the own keys did not reach stops it: somebody answered in the terminal. A text goes in line by line, each line as a round of its own.
4. The result `unknown` is written, then one more look, then the last key.
5. The proof is the `PostToolUse` of the call. That hook compares the answers that the provider reports (`hasAnswers`) with the result, and makes it `confirmed` only when they are equal. It also removes the record and sets the status. The command waits 5 s for it. The screen is no proof: a cancel closes the dialog too.

**The proof of a decision** is another one: the hook after Allow comes only when the command ends, and a denial has no hook. The dialog must be gone for 300 ms, with something that is known in its place: the open input box, or the dialog of another record. Then the command itself makes the result `confirmed`, removes the record and sets the status: `idle` after a denial without a text for the main agent, because that ends the turn, else `processing`. That idle has `idleReason: "interrupted"`: the user ended the turn, so there is no "Your turn". A `PostToolUse` that comes first confirms an Allow, but never a Deny.

`show` is no answer: it gives `{}` with a scroll or without one, writes no result, and the rules below are not for it.

| Result | Exit |
|---|---|
| answered now | `{}` |
| the same answer again | `{"already": true}`, no key |
| not the prompt on the screen, or somebody began in the terminal | `CONFLICT`, no key |
| stopped after some keys | `CONFLICT` with `details.partial` |
| the last key failed, or nothing proved the answer | `INTERNAL` with `details.unknown` |

A prompt with a `partial` or `unknown` result never gets a key again. A session that ended or crashed gets no result. Results stay after their record (the last 20): a retry can come after the hook deleted it, and a late hook can still confirm it.

Each answer is one line in `${YACO_HOME}/answers.jsonl` (0600): when, session, prompt id, `by` (`user` or the handle of the parent), decision and result. It has no command and no text, because they can hold a secret.

### The parent first

`yaco agent ask-parent <child>` sends the open permission request to the session that started the child, from `yaco-app`, a name that no session can have: the request as one JSON string, what the parent may decide, and the command to allow it. The parent answers with `yaco agent answer`, or does nothing, and then the user is asked. The app server runs the command and keeps the time. -> See: [notifications](../app/ui/notifications.md#a-permission-request-of-a-child)

It refuses, with nothing sent, when the parent is gone or another session has its name, when the parent is blocked or has unsent text, and when the screen does not show exactly this request. The limits are words to an agent, not a sandbox: the rights to answer are those of `assertMayAnswer`. `yaco agent send` of an agent is refused while a permission waits, because its Enter would allow what the dialog shows. `by: "user"` in the log is not a proof: an agent can set the environment of the app for its command.

### Keys

A permission takes one key: `1` (Claude, and the plan menu of Codex), `y` (Codex) or the number of its row (a plan) allows once, and Escape denies. None of them depends on the current row, which can be "always allow"; Enter does. A question never gets a digit: in a permission dialog, 2 or 3 is "always allow". Rows are reached with Up and Down. Space, Tab and Enter go out only when the footer names them.

## Limits

- Between the last look and the key are 10-25 ms, up to the 100 ms limit. When a person answers in the terminal in that time and another dialog opens, the key goes there. `1` and `y` then allow that request once. The number that approves a plan could be "always allow" there, so a plan gets no key while another request is open; one that comes in just that time is not covered. The last Enter of a refusal with a text takes the row that is current then.
- A plan that somebody edits from the dialog (ctrl+g) sends no hook. Chat has the plan from before the edit, and sees the difference only in the rows that the pane shows, or by "plan saved" in the footer, which goes away after some seconds.
- The proof of a decision does not say who pressed the key: when somebody in the terminal decides in the same moment, Chat reports its own decision, and the log has the real one.
- In a changed file, a space that is cut off before a wide character does not show: a request that differs only by that space looks equal.
- A text with two spaces exactly where a row ends is not recognized: `partial` for a question, Terminal for a permission.
- Two requests that differ only in a space or a line break where a full row ends look equal. It matters only when the hook of the shown one was lost: with both records there is no key.
