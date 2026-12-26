# Chat View

The chat of a live agent session: its provider log as native text, and a composer that types into the same tmux session.

## Owns

- The chat/terminal setting of a device and its toggle
- Transcript reads (signal and poll), page merge, tool groups, diffs, folds, copy, file paths, scroll behaviour
- The clock and the running command
- The status bar below the composer
- The composer, the life of a sent message, Stop, the blocked card, the choices of a question beside the work, the suggested reply
- The `@`, `/` and `$` pickers and the prompt history
- The prompt bar: the way back to a prompt of the user
- The images of a draft and of a sent message
- Dictation into the draft

## Does Not Own

- The skills, commands and tokens of a provider (see [../../cli/providers.md](../../cli/providers.md#composer))
- The log parser and its record tables (see [../../cli/providers.md](../../cli/providers.md#chat-transcript))
- The routes (see [../backend/routes.md](../backend/routes.md))
- Audio capture, transcription and the compose tray (see [../frontend/hooks.md](../frontend/hooks.md#usevoicets))
- The terminal view (see [workspace/sessions-and-terminal.md](workspace/sessions-and-terminal.md))

## Related Code

`ui/src/chat/`, `ui/src/workspace/panels/TerminalPanel.tsx`, `ui/src/workspace/GroupTabBar.tsx`, `server/src/lib/chat-watch.ts`, `server/src/lib/live-text-lease.ts`, `ui/tests/e2e/chat-view.spec.ts`, `ui/tests/e2e/chat-switch.spec.ts`, `ui/tests/e2e/chat-pickers.spec.ts`, `ui/tests/e2e/chat-images.spec.ts`, `ui/tests/e2e/chat-push.spec.ts`, `ui/tests/e2e/chat-async-question.spec.ts`, `ui/tests/e2e/chat-parity.spec.ts`, `ui/tests/e2e/chat-turn-fold.spec.ts`, `ui/tests/e2e/chat-progress.spec.ts`, `ui/tests/e2e/chat-status-bar.spec.ts`, `ui/tests/e2e/chat-live-text.spec.ts`, `ui/tests/e2e/chat-rewind.spec.ts`, `ui/tests/e2e/chat-voice.spec.ts`, `ui/tests/e2e/chat-prompt-nav.spec.ts`, `ui/tests/e2e/chat-agent-message.spec.ts`, `ui/tests/e2e/chat-subagents.spec.ts`, `ui/tests/e2e/chat-plan.spec.ts`

## View Setting

`localStorage['yaco-agent-view']` holds `chat` or `terminal` for the device. If it is not set, a mobile layout shows Chat and a desktop layout shows Terminal. All agent panes change together.

The toggle is in the pane header on mobile and at the end of the group tab bar on desktop. A shell session has no chat, so it has no toggle and is always a terminal.

**What stays mounted.** The chat is mounted only while it is shown.

| Pane in Chat | Terminal |
|---|---|
| desktop, its terminal was shown before | stays mounted behind the chat, so the way back needs no new WebSocket and no tmux attach |
| desktop, never shown | not mounted |
| mobile | not mounted: a phone in Chat holds no tmux client and does not resize the TUI under a desktop viewer |

The hidden terminal obeys the rules of a hidden tab: it takes no input and sends no resize. It goes when the pane gets another session or becomes mobile. If its PTY ends, only the terminal goes, and the chat stays to show the status. A mounted pane has at most one terminal, so the cap of six bodies for each group also limits these tmux clients. -> See: [workspace/sessions-and-terminal.md](workspace/sessions-and-terminal.md#keep-alive-across-a-tab-switch)

The focus follows the switch: to the composer in Chat, and to the terminal in Terminal. If more than one pane changes, the focus stays in the terminal pane that has it. It also stays in an editor or another input that has it.

On a desktop, what the user types after a click in the text goes to the composer (`useTypingAnywhere`). It gets the focus at the end of the click, because a browser asks an input method only while an input has the focus: with a focus at the first key, `nihao` gives a raw `n` in Chrome on a Mac. Until the user types, the keys are still those of a reader: Space, the page keys and the arrows scroll, Enter sends nothing, and Escape does not stop the agent. A click on a link, a button or a row that opens leaves the focus alone, and so does selected text or an open question of the agent.

A pane in Chat waits for the session list before it mounts a view: it does not know yet if the session is a shell, and a terminal would attach to tmux.

## Transcript

`useChatTranscript` reads `GET /api/sessions/:handle/chat` when the server signals new log content, and also polls it: each second while the session is `processing` or a sent message waits, else each 4 s. It stops while the pane or the document is hidden, and reads at once when it is visible again. A pane has one request at a time. A request without an answer ends after 20 s. A failed request keeps the items, shows "Reconnecting…" and is tried again after 4 s; an older page at the first read after that. Older pages are read while the start of the list is near; each round reads the new items too, so a history that cannot be read does not hold up the replies.

**Signal.** The server watches only what a Chat reads now: the log, the folder of the running tools and the [live text](#live-text) (`chat-watch.ts`). It joins the changes of 50 ms and sends the SSE event `chat` with the session handle and no content. The client then reads after its offset, as a poll does; a signal during a read gives one more read after it. Append to screen, local, 40 samples for each provider and layout: p50 about 85 ms, p95 97 to 116 ms, and up to 171 ms on a machine under load. Two live sessions, 34 messages each: p95 107 ms (Claude) and 104 ms (Codex).

- **Lease.** Each `/chat` read keeps the watches of its session for 10 s. A closed or hidden chat and a closed tab read no more, so they end without a goodbye. All readers of a session share them.
- **Which file.** Each read compares the file that the reader resolved with the watched one, by device and inode. So the watch follows a `/clear`, the new rollout of a Codex rewind, and a replaced file, and the other clients get a signal. The first look at a new file is a poll: 1 s while busy, 4 s while idle. A log that does not exist has no watch until a read finds it.
- **Fallback.** The poll does not depend on the state of SSE or of the watch. When a signal is lost, the next read starts at most 4 s after the answer to the last one. Signals do not shorten the 4 s after a failed read.

**Merge rule.** A page is appended when its `logId` is that of the page held and its `start` is the offset that was asked for. If not, it replaces everything, and the list starts new: scroll, freeze and open rows are those of one content. This one rule covers `/clear`, a resume, a truncated log and a long sleep.

**Left branches.** The chat shows what the agent has in its context. A prompt that was taken back or rewound in Claude stays in the log with all that came of it, and `liveItems` drops it for the drawing: all from `leaves` of an item up to that item. -> See: [providers.md](../../cli/providers.md#chat-transcript)

- The pages that are held keep every item. A left record still settles the message that it is of, ends the note after a Stop, and is the last event until a new one comes. The prompt history has the left prompts too, as that of the terminal does.
- A branch goes away when the next prompt is in the log, not at the rewind: until then the log does not say it.
- `liveItems` also drops `/model` and `/rename` when their notice follows: yaco types them itself, and the notice says what they did. One that changed nothing ("Kept model as …") goes too.
- `liveItems` runs after the cut of the frozen tail. So a branch that is left while the user reads it stays until the user goes to the end of the list.
- Codex goes on in a new log after a rewind, and the merge rule replaces the page.

**Page cache.** `pageCache.ts` keeps what a closed chat read last, in memory. The chat shows it at once when it opens again, and then reads what is newer; the merge rule decides if that is appended or replaces it. The cache holds about the newest 60 items of each chat, one page of the server, for the 10 chats that closed last. The cut is between two log records, so `start` stays the start of a line and an older page joins there. For a sent message that waits for the log, all that came since it was sent stays too, and the page is not dropped until the message is settled. A chat that was closed away from its end, as long as it is one of the 10, also keeps all that is below the place where the user read; with more than 5000 items there it opens at its end.

A cached page can be old: the log can be longer now, or another one. So Send, Stop and the 15 s of a sent message wait until the log was read once since the pane is on screen, and again when an older page shows that the log is another one. Each of them notes the log and its end, and an old end would let an older record settle a new message. Text and focus do not wait.

**Tool groups.** Consecutive tool calls are one collapsed row, for example "Ran 6 commands, made 3 edits". Closed, it is grey: the counts, that of the last call at the end, then the files that it edited (two names, with their lines, and the number of the others) or, without an edit, the file or the command of its last call. One command alone has the description of Claude in place of the count; without one, the command, and what only prepares it (`cd`, variables, `set -e`) is left out. One tool of another kind has its name. It opens to its calls, and a call opens to its input and result, with the exit code and duration when the log has them. An open row hides the command and the folder in its first line, because they are below it in full. A group of one call opens directly to them. A command of Claude that goes on in the background says "Started". A `thought` is a closed row of the group and does not part it. Open rows are kept by call, because an older page can extend a group at its top. A group draws again only when its calls, results or open rows change, because each new item draws the list again. Typed text and the [live text](#live-text) do not draw the list of the log again (`Blocks`). A result is matched to its call by id, and is dropped if the call is not loaded.

**A call that may not have run** is not said to be done: the group says "Requested 1 command", not "Ran". That is a call with no result, and a failed one with no exit code: it can have been declined or blocked. One that Claude itself refused (`<tool_use_error>`, for example an edit of a file that changed) is "Tried 1 edit", with "1 failed" at the end of the row. A call with no result says "No result yet" while its turn goes on, and "No result" after that.

**A call that runs** is "Running 1 command", or "Ran 2 commands, running 1". The log cannot tell this: the ids come from [what the agent does now](#what-the-agent-does-now).

**Long outputs.** A page has 4000 characters of an input, an output or a diff, with a mark for what is missing. "Show all" at the mark reads the rest (`chat-texts` route), and the row keeps its top. Copy at an input and an output takes all of it. A picture that the agent read is small below its call.

**Edits.** `ToolDiff` draws the diff of the result in place of the input, in the colors of the diff view and with the signs. The code has its own colors (`lib/diffHighlight.ts`), up to 50,000 characters. The row has the file name, then the folder, then the counts, so that a narrow row cuts the folder. A path is relative to the folder of the session (`shownPath`). All lines of a new file are added ones. A group of one call has them in its own row. A failed edit shows its error too.

**Events.** `info` (a line beside the conversation), `turn_end`, `branch`, `subagent_state` and `compact_sizes` are not events. `lastEvent` skips them, so that such a line does not hide an interrupt or a returned prompt and does not unlock Stop. They do not settle a slash command either. A failed turn of Codex has no hook, so an error with a `turn_end` after it ends "Working" before the status does (`hasFailed`).

**The end of a turn** is the thin line "Worked for 2m 14s · 14:05" from 10 s on. It stands above the answer: before the first text after the last work of the turn, and after the last question that the user answered there (`answerStart` in `transcript.ts`). A turn without tools has no line.

**An older turn is folded** (`foldTurns` in `turnFold.ts`). When the user sends the next prompt, the work of the turns before it becomes one line, "Worked for 4m 02s · 32 steps · 8 messages". A tap opens it in place, and it stays open. The newest turn never folds. A message of another agent has a turn of its own, but folds nothing. In view stay:

- the last text before each end of the work, with the messages directly before it, and what comes after the last one. An agent that goes on by itself, for example when a command in the background ends, has several answers to one prompt. A prompt in the middle of the work ends a turn too;
- a question or a plan with the text before it, and its answer. The CLI marks them: `callId`, `asks` or `isPlan` of the text, `answers` of the reply;
- an error of the provider, a stop, a recap, a subagent that still runs, and a file or picture that the agent gives to the user.

Where one of these is in the middle of the work, there is a line above and below it, and a tap on one opens all of the turn. A single row does not fold. While the user reads further up, nothing folds: also not when a subagent there ends. What a row does depends only on the rows below it, so an older page changes nothing that is drawn. The span counts a fold as one row, also an open one.

**Time.** An answer has its time beside the copy button: on hover, and on touch only at the last text before a prompt or at the end. On a prompt it is a tooltip, and on touch it is in the list of prompts.

**Compaction.** "Conversation compacted · 260k → 19k tokens". Claude logs the sizes before the command and the notice after it, so `toBlocks` joins the two.

**Long prompts.** A user message above 600 characters or 8 lines is clipped to 8 drawn lines, with "Show all". When all of it fits in a wide chat, there is no button; that is measured before the first paint. A sent bubble has the same rule.

**Messages of agents.** An `agent` item is one row with the name of the session that sent it and its first line (`AgentText`), and not a bubble. A long one opens in place, as a long notice does. The name opens that session (`useChatPeers`), as long as one of the project has it that is older than the message: a later one is another agent. It starts a turn, as a `user` item does (`isPrompt`), but it is no prompt of the user: the prompt history does not have it, and it settles no sent message, except one in which the user pasted the mark itself. -> See: [providers.md](../../cli/providers.md#messages-between-agents)

**Unknown items.** An item of a kind that the page does not know draws nothing: the server can be newer than an open page.

**Long notices.** A `notice` or `info` of several lines or above 160 characters is one closed row (`NoticeText`): its first line, and what it says after the command that it quotes. It opens in place.

**Text size.** On a desktop, messages and the input are 13 px on a line of 19 px: this looks as large as the 12 px mono text of the terminal. A touch device has the UI scale, 14 px on 22 px.

**Copy.** One button for each assistant message (its markdown source) and one for each code block. They are always visible on touch, and on hover or focus elsewhere. The button of a message is in the gap below it and adds no height.

**File paths.** Inline code, a link and the path of a tool call open a file when they can name one in the open checkout (`filePaths.ts`). The rule is lexical: a text with a scheme or a space, or a path that leaves the checkout, is no file. A name without a folder needs a known extension, because `session.status` looks like a file too. The editor shows one checkout: while another one than that of the session is open, a path is text, and a link shows its label and its path.

An agent names a file from the folder where it works, and that folder moves. So each item has the `folder` of its moment. A tap (`useChatFiles`) opens the first that exists of:

1. the path from that folder, then from each parent up to the root of the checkout;
2. the same from the folder of the session;
3. the files of the search index of the session whose path ends as the name does. One match opens. Of several, the closest to the folder opens, and a message names it. The index can have a deleted file, so each match is checked first.

The checkout is lexical, as in the explorer: a link in it can lead to a folder outside.

A file that is nowhere gives "File not found" with the name. An absolute path is only itself. A line number stays. When the folder of the agent is not known, the search begins at the folder of the session, and a message names the file that opens.

**Markdown.** Agent text can quote fetched web pages, so it is untrusted. `chatMarkdown.ts` uses its own `Marked` instance with the HTML tokenizers off: a tag in the source is text. Links open in a new tab and only for `http`, `https` and `mailto`; one that cannot open shows its label and its target. The copy and path controls in the HTML have no handlers: `runTextControl` reads their `data-copy`, `data-wrap` and `data-path`. A code block with a line that does not fit has a button to wrap it. Text that nests too deep to parse is shown as it is. An image is shown as a link, because its URL would otherwise load without a click. A table breaks at words only, and scrolls when it is wider than the chat. A `diff` block has the colors of a diff. Standard markdown does not end a bold text between punctuation and a letter, which Chinese writes without a space (`**完成。**下一步`); the rules of `lib/cjk.ts`, which the preview uses too, accept it. They also end an address before a CJK mark.

## Subagents

The subagents of Claude Code and Codex. Those that start one after another are one block (`SubagentGroup`) with a row for each: state, name, kind and time. While one works, its row has a clock and its last step. The notice of Claude that one finished is shown only when its row is not loaded; the notice of a failure has the reason and always stays.

- **State.** `foldSubagents` joins the start of each with all later states of the loaded items, so a row changes also while the user reads above. Without a state, a call runs while a hook or the open turn says so. One that worked when the process of the agent ended has "no result".
- **Last step.** `useSubagentSteps` asks each 2 s, one request for a block, while the block is on the screen, the page is visible and no transcript covers it.
- **Transcript.** A row opens `SubagentView` over the list: a Back bar and the same `MessageList` with the log of the subagent. It is read only while it is open, each second while the subagent works or its state is not known, else each 4 s, with no signal. Back or Escape goes to the chat, where the user read. A nested subagent opens in the same way, one level deeper.
- **Composer.** It is hidden meanwhile, because the terminal takes text only for the main agent. The card of a blocked agent stays.
- **Result.** It is the last message of the transcript, and the row does not repeat it. Claude also logs a notification that starts a turn: that is a notice, "Agent … finished".
- **Permission.** "From a subagent (…)" in a card opens the transcript of the one that asks, when its id is known. A nested one has no row in the list of the session, so its bar shows no state.

-> See: [providers.md](../../cli/providers.md#subagents)

## What the agent does now

The last row of the messages says `Working 1:23 · npm test +1`, or `Compacting 0:14` while a compaction runs (`context.compacting`): the time of the turn, the newest call that runs, and how many others run. The time comes first, so that a phone cuts the command. A call with no command, file, pattern or query shows the name of its tool.

The data is `live` in the answer to each `/chat` read: `{ turn, startedAt, tools: [{ id, tool, detail, startedAt }], text? }`, or null with no open turn. The hooks of the agent write it. -> See: [state-contract.md](../../cli/state-contract.md#running-tools)

- **It is no part of the transcript.** `useChatTranscript` holds it next to `page`. Each read of newer items sets it, also when the log has nothing new and also to null; a read of older pages does not. It is not in the page cache, so a switch starts without it.
- **It shows only while the agent works.** An interrupt has no hook, so its call stays in the data until the next prompt. An interrupt in the log that is newer than the start of the turn ends it on the screen, also after the next send (`openTurn`).
- **A result in the log ends a call too** (`runningTools`). No hook follows a call that was declined. When the page does not reach back to the start of a call, older pages are read first, and the call is not shown until then.
- **The row is below the newest message and scrolls with it.** Its place is always there, so no message moves when the work starts or ends. A user who scrolled up sees Stop in the composer.
- **The clock** starts with the turn. It goes on over a permission and a queued prompt. The end of a turn can be read before the status says it, and the clock does not jump then. For a session whose hooks name no turn, it counts from the status.
- Codex logs a command only at its end, so only this row shows it while it runs.
- While a permission is open, the row is empty. No hook tells that the user approved in the terminal, so the status then stays `blocked` until the call ends. An Allow from Chat sets `processing` at once.

Hook to screen, live, three samples each: 137 to 151 ms (Claude, desktop size) and 34 to 180 ms (Codex, phone size).

## Status bar

The bar below the composer (`StatusBar`) says what the terminal of the agent says below its input, in the same words and colors:

```
chat-ux (task/chat-ux)  Opus 5.6 medium  71% left (1M)          bypass permissions on  1 shell, 1 monitor
```

The CLI makes all values, from the log, the settings, the git files and the hooks. -> See: [providers.md](../../cli/providers.md#session-state), [state-contract.md](../../cli/state-contract.md#background-work)

| Part | Color | Says |
|---|---|---|
| folder, branch | green, yellow | where the agent works now. The full path is the tooltip, and a click shows the changes there |
| model, effort | cyan | what the next turn uses, also after a change by hand. A click opens a panel to choose another one for this session (`ModelPanel`); it waits while the agent works. It is not there before the first answer of the agent. -> See: [providers.md](../../cli/providers.md#model-and-effort) |
| context | magenta | the percent that the terminal shows as left, and the size of the window. From 20% down in the warning color, from 10% down in red. Without a known window `420k used`; after a compact of Claude nothing until the next answer |
| mode | red, violet, orange, cyan | the permission mode. The default mode says nothing |
| background work | blue | the shells, monitors and subagents of a Claude session that run; the shells of Codex, also those that a Stop left running. A click lists them with description and command (`BackgroundList`) |

- **What is not known is not there.** No part has a placeholder.
- **The mode is the newest of two sources.** Claude logs a change by Shift+Tab only at the next prompt, so `useMode` also reads the footer of its terminal: once when the chat gets visible, at each change of the status, and when the window gets the focus. A mode that the log brings after a look is newer. Codex logs each change at once.
- **The background work can differ from the footer of Claude in form.** Claude says `3 background tasks` when subagents run beside other work, and gives no number when only they run. Its `← 2 agents` is the agent view of the machine, not work of the session.
- **Two rows on a narrow pane** (a container query on `.chat-view`, 680 px): the place at the left and the context at the right, and below them the model, the mode and the background work. With the keyboard of a phone open the bar is not there: its two rows go to the messages. The rows have a fixed height, also when they are empty, so the composer does not move.
- **The texts are fitted by the number of characters** that a row has (`statusBarFit.ts`), because the font is mono. The branch is cut at its start, because its end names the task: `(…chat-ux)`. With less than 9 characters it goes, and then the folder is cut. In the second row the effort goes first, then `2 shells, 1 monitor, 2 agents` is `5 background tasks`, then `5 tasks`. The tooltip has the whole text. Model name, percent and mode are never cut, and no row wraps. When also the shortest texts are longer than the row, its end is not on the screen: `Opus 5.6  bypass permissions on  5 tasks` needs 40 characters, and a pane of 350 px has about 46.
- Each page has in `context` what it changes, and `mergeNewer` puts that over what is known. So a page without numbers blanks nothing. The branch and the background work change without a record: a poll with no new item brings them too. A page that replaces the transcript replaces the context. It is part of the page cache, so a switch shows it at once.

## Live text

A reply of Claude is on the screen while it is written. It is below the last item of the log, above the messages that wait and the working row, and it is drawn as its log record will be. The source is a hook of Claude, never the terminal. -> See: [state-contract.md](../../cli/state-contract.md#live-text)

- **The log is the truth.** The preview is `live.text`, so it is no item, has no offset and settles nothing. The page and `live` come in one answer and are drawn at once, so the record takes the place of the preview with no gap.
- **When it goes** (`previewOf`). No field pairs a message with its record. The preview is hidden when an `assistant` item of the turn has the same text, or starts with it while the message is not final. The test has no memory. Two replies with the same first sentence: the second one is hidden until its text differs, and those words are on the screen then. An item of a branch that was left does not count, because it is not on the screen. The preview also goes with the turn, with an interrupt, and when its record can be on an older page that is not read.
- **The order of the answer.** The server reads `live` first and the log after it, so the log is never the older one. The record comes about 100 ms after the `Stop` of Claude; the `Stop` hook of yaco waits 120 ms before it ends the turn.
- **A user who scrolled up** keeps the preview as it was then. More text shows the pill.
- **Its paths** open from the folder of the last thing that the agent wrote or ran (`lastFolder`). Its record says the folder itself, so after a `cd` the two can differ until the record is there.
- **The last three rows are always laid out.** With `content-visibility` a new row has a placeholder height first, and the text would move.
- **No preview** with Codex, and for the message that is under way when the Chat opens. Chat then works as without it. A Claude session that runs during the install can need a new start.
- **In a turn with a tool call**, Claude gives the text of a message at its end, and its terminal shows it then too. So the preview grows only in a turn with no tool call before it.

## Scroll

The scroller is a reversed column (`flex-direction: column-reverse`) with one child that holds the items in normal order. The browser then holds the bottom, and an older page added at the top moves nothing.

- **Only a part is drawn** (`Span` in `transcript.ts`): the newest 200 blocks, or those around the prompt of a [jump](#prompt-bar), 50 above it and 100 below: a jump waits until they are drawn, and most of them are texts, because older work is folded. The part is counted from the end of the list, so an older page that comes in does not change it. 100 more are drawn when the reader comes near its start or to its end; those that are loaded come before a request. What comes in at the end would move the text, so `scrollTop` is corrected, 100 ms after the last scroll event: at the end of the list a touch scroll has no momentum left. The search of the browser finds only what is drawn.
- **On a phone a long answer stops at its start** (`useAnswerHold.ts`): while the agent works, the list follows the end until the start of the last answer reaches the top of the view, and then holds. What comes later is drawn below when the user has read down to it, without a jump; when the next prompt has put that text in the fold of its turn, the turn is open. The arrow, a send, or the bottom with nothing more below follow the end again. It is the same for a long answer that came while the user was away, in another pane or with the phone in the pocket: the chat, which was at its end, opens at the start of that answer, but not of one whose live text, or most of it, was on the screen when the user left. A chat with no place from before, as after a tap on a push, opens at its end. On a desktop the list always follows.
- **Frozen tail.** When the user scrolls away from the bottom, the end of the list freezes, sent bubbles included. As long as it is frozen, a round arrow leads back to the end; when there is something new it is the pill "New messages", which leads to the first new row, or to the end when all of it fits. A tap on the arrow, a send from the composer, or a scroll to the bottom ends the freeze. An answer to a [question beside the work](#questions-beside-the-work) does not: it shows the pill.
- **A pane that gets another width** keeps the block at the top of the view where it is, for a reader who is not at the end.
- **The line "New"** (`useNewRows.ts`) is above the first row that came while the list was held, while its pane or the page was not shown, or while the chat was closed. The chat keeps the end of the log at that moment, and the time of the return: a row that came later came under the eyes of the user. A message of the user has no line above it. When the row is in the fold of a turn, the line is above the fold, also when that is open. The line stays until the user sends something. A reload forgets it.
- **A chat that closes and opens again**, as each pane switch of a phone does, is where the user read it (`useReadingPlace`, which saves the place each time that the scroll rests, because a split builds the pane again): the same frozen tail, the same open rows, and the block that was at the top at the same place. The rows around that block are drawn; when the list opens at the end of that part, it reads on by itself. A page that does not reach back to it, as that of a subagent can, opens at its end. What came in the meantime is behind the pill. After a reload, the block, its place and the open rows come from `sessionStorage` (`storedPlace.ts`): older pages are read for at most 2 s until they have it. A new log and a tap on a notification open the chat at its end; a chat that is open goes there (`showChatEnd`).
- **No code writes `scrollTop` in a scroll or touch handler.** Such a write ends the momentum of a touch scroll on iOS. Only what the user does on purpose writes it: the pill, a send, a [jump to a prompt](#prompt-bar), the opening of the chat, the rows that come in at the end of the drawn part, and a disclosure (a tool row, a folded prompt), whose top stays where it is while it opens downward, also when that is below the visible area.
- **The foot row of the composer has a constant height.** It shows a problem of the session (`Starting…`, `Reconnecting…`, `Crashed`), a suggested reply or a take, Stop, the mic and Send. A row that comes and goes would move the text that the user reads.

## Find in this chat

`Cmd+F` (`Ctrl+F` on other systems) opens a bar over the list while the chat has the focus (`useFindKey.ts`, `FindBar.tsx`, `find.ts`), because the find of the browser sees only the rows that are drawn. It searches the prompts, the answers and the messages of agents, in the whole log, which the page loads while the bar is open. It does not search the output of tools, subagents or other chats. Each match is a message: Enter and Up go to the older one, Shift+Enter and Down to the newer one, and all places in the drawn rows are marked. A match in the fold of a turn opens that turn. Escape closes the bar. With the bar open, `Cmd+F` is that of the browser.

## Prompt bar

One line above the messages (`PromptBar`) has the prompt of the user that the visible text answers, a button for the previous and one for the next prompt, and, on a tap on its text, the list of all prompts. It is the same on a phone and a desktop. It is not there without a prompt, and not while the keyboard of a phone is open.

- **Only prompts of the user**, drawn or not: the items of kind `user` that are not of a left branch. The first prompt of an agent that another one started is of that kind too.
- **The transcript of a subagent** has the title "Prompts", because they are not of the user.
- **A prompt that is chosen in the list** opens the fold of its turn. The arrows do not.
- **Previous** goes to the last prompt that starts above the visible text: in an answer, the prompt of that answer. In the last answer it goes first to the start of that answer (`stopAbove`), also while the agent writes it: a long one leaves the user at its end. That stop is left out when the prompt and the start of the answer are in one view. **Next** goes to the next one, and after the newest to the end of the list. After a jump, both count from the prompt where it went (`around`), until the user scrolls or goes to the end: one on the last screen cannot reach the top.
- **The place.** The prompt is at the top. If it is so tall that its answer starts below the middle, that start is at the middle (`landingShift`).
- **What is not loaded.** While the list is open, and after "previous" with no older prompt loaded, older pages are read with `large=1`: up to 1000 items or 64 MB each, until all is there, the list closes or the prompt is found. Between two of them the new items are read, so replies go on. A 461 MB log has 9 such pages. A bar with no prompt loaded says "Your prompts". A scroll drops a jump that waits.
- **New output does not move the reader.** A jump freezes the tail, also at the bottom, where only the arrow, "next" or a send ends that.
- **Rows have their real height from the target of a jump to the end of the drawn part** (`laidFrom`), until the tail goes on. A row that was never drawn has a placeholder height. Without this a jump over many rows ends thousands of pixels away, and the text moves while the user reads on. Rows above the target grow upward and move nothing.
- **One write of `scrollTop` for each tap**, at once or when its page is there.

## Composer

| Session status | Foot row | Input |
|---|---|---|
| `processing` | the clock, the running command and Stop; nothing after a Stop until a message is sent | enabled, the agent queues the text |
| `idle` | the suggested reply, or empty | enabled |
| `blocked` | empty; a [card](#questions) above has the question or the [permission request](#permissions), or the reason and "Open Terminal" | takes text for later; Send is disabled |
| gone from the list, until a second look after 3 s closes the pane; [after a crash](workspace/sessions-and-terminal.md) it stays | Ended, and Continue: the same conversation opens again, with its name | disabled; the last text stays, and model and background work open nothing |
| `starting` | Starting… | takes text and images; Send waits for the agent |
| `crashed` | Crashed (exit code), and Continue: a new session goes on, as in the menu of the row | disabled |
| `idle` at a usage limit | Usage limit, and Continue, as in the bell | open |

**Text goes out only while `idle` or `processing`, as a safety rule.** A send ends with Enter, and Enter accepts an open permission or startup dialog. The server refuses such a send too (409). The input stays open while `blocked`, so that a dialog does not stop the user in the middle of a word, but a pane that opens then does not focus it. The status can be wrong while two subagents ask, so the CLI also looks at the screen before each key. -> See: [state-contract.md](../../cli/state-contract.md#send-guard)

- Desktop: Enter sends, Shift+Enter and Alt+Enter are a new line. Mobile: Enter is a new line. Enter during IME composition never sends.
- The draft, the sent messages and the Stop lock are held in memory by session (`sessionStore.ts`), so a change of view or tab keeps them. The draft, the sent messages and the half-made answers of the newest five prompts are also in localStorage (`yaco-chat-draft:<handle>`, `yaco-chat-sent:<handle>`, `yaco-chat-choices:<handle>`), so a reload keeps them. All of it follows a rename of the session, and a send, a Stop, an upload or a dictation that still runs ends under the new name (`chatOwner`).
- The input grows with its text: on the desktop to 40% of the height of the chat, on a phone and below an open card to 168 px.
- Escape in the composer is Stop, with the same lock. An open list closes first, and during a voice take it does nothing.
- Stop sends one Escape, but not while a dialog is open: then the reason is shown. It is then disabled until the status or the last item changes, or 3 s pass. A double Escape opens the rewind dialog of Claude.
- The root carries `data-terminal-surface`, so that the keyboard shrinks the layout as it does for the terminal. -> See: [mobile.md](mobile.md#virtual-keyboard)

**Sent messages.** One message at a time goes to the terminal: two sends would type into one input box. Send and Stop wait for each other too: an Escape must not fall between a paste and its Enter. An Enter in that time (about 1 s after a Stop, up to 3.5 s when the log does not show its end, for example because a message that waited begins) is kept, and sends the draft when the wait ends; not when the draft is another one by then, the Stop failed or took more than 70 s, or the terminal holds text. A sent message is a dimmed bubble until a newer `user` item has the same text, whitespace aside. Each `user` item settles one message, but not before the answer to its request: another client can have sent the same text. If the server refuses the send (4xx), the text returns to the draft with the error. When the connection dies on the way, the bubble stays until the server tells what became of the message: it arrived, or the text returns with "Not sent". It is never sent later. -> See: [state.md](../frontend/state.md) A send that fails in another way (an error of the terminal, a restart of the server) can still have arrived: the log is read again, and the text returns unless it is there, with "Not confirmed" in place of "Not sent". If the agent is idle for 15 s and does not log it, the bubble says "Not confirmed. Check Terminal." and can be dismissed, or its text and images go back into the draft with "Edit"; the 15 s start again when the chat is mounted again. Codex does not log slash commands: any later event settles one that did not wait behind a turn, and one without a record says "Sent. See Terminal for the result." in place of "Not confirmed". A shell command (`!ls`) settles on its record or, in Codex, on its call, and a command that Claude does not know on the line that says so.

**Two commands are work of yaco** (`ownCommands.ts`) and do not go to the agent: `/resume` opens the History tab, and `/rename x` renames the session of yaco, which gives the name to the terminal too. Spaces become hyphens. A title that cannot be the name of a session, and `/resume` with an argument, go to the agent.

**A menu in the terminal** gives no `blocked` status. The page looks for one (`useMenu`) after each command that the user sends and after a send or a Stop that the terminal refused, 1 and 5 s after a session without messages is shown, and then every 2 s while it is open and seen. `TerminalNote` says so above the composer, with the reason of the refusal, "Open Terminal" and, only when the menu says that Escape closes it, "Close it". After "Open Terminal" the pane is in Chat again as soon as the input box is back, unless the user changed the view by hand. The same note, without a menu, has "Open Terminal" for text that waits in the input box.

**Messages that wait.** A message sent while the agent works says "Queued" until the log shows it. The log cannot give the waiting text after a reload: Codex does not log it, and Claude logs none during `/compact`. So the sent messages come from localStorage, and only the device that sent one shows it. When the newest page starts after the oldest waiting message, older pages are read until that offset is covered. Before that, no record settles a waiting message, and its 15 s do not start.

| Case | Claude Code 2.1.357 | Codex 0.180.0 |
|---|---|---|
| Sent during a turn | waits for the end of a tool call or of the turn | logged at once |
| Sent during `/compact` | waits; then each is its own message | waits; then all are ONE message, which settles all their bubbles |
| Stop while messages wait | they are sent at once, each on its own | during a turn: they are in the log, with no reply. During `/compact`: all go into the TUI input box as one text |
| Stop before the first output | the prompt can go back into the TUI input box | the prompt stays in the log |

**Edit a message that waits** (Claude). The last bubble that says "Queued" has "Edit": all messages that wait come back into the draft, because the terminal has one key for all of them. `yaco agent take-back --waiting` presses it only when the log says that exactly these messages wait: another device or an agent can have sent one too. Until the answer comes the text stays in its bubble (`returns`), and the draft is free. When no answer comes, or after a reload, the bubble says "Not confirmed" until the user dismisses it, or puts it into the draft with its "Edit". The turn goes on. A picture or a command that waits has no Edit. When somebody takes them back in the terminal, the log says so (`taken_back`) and the bubbles go away, also for a reader above the end.

**Quote.** A selection in the transcript shows "Quote" below its end, on a phone in the middle below it. It puts the text as a Markdown quote below the draft, and the user writes under it.

**Text in the input box of the terminal.** A send would join it. `yaco agent send` refuses instead (409), and the text returns to the draft with the reason. After a Stop, the server looks at the box once. If it holds the prompt of that turn (Claude), the prompt goes back into the draft and the box is emptied (`yaco agent take-back`). If it holds other text, or a picture, Chat says so until the agent answers again or a message is sent, and all messages that waited say "Not confirmed. Check Terminal.": they can be in that box. The user sends or deletes the text in Terminal. When the answer about the prompt is lost, nobody knows if the box still has it: it is a "Not confirmed" bubble with "Edit", and Chat says that it can still be in the box.

**Suggested reply.** Claude Code can show a next prompt as dim text in its empty input box. It is only on the screen. `useSuggestion` asks for it 1, 3 and 8 s after the session became idle, for a visible chat only, and three times at most for each idle period: each look is a tmux process. The foot row shows it while the draft is empty. A tap, or Tab in the input, puts it in the draft; it is never sent by itself. During a voice take the row shows the take, and Tab takes nothing. A pane that is too narrow cuts it off, and then there is none. Codex has no such feature.

## Questions

`PromptCard` takes the place of the reason card while the session is `blocked`. `usePrompt` asks the server what is open: at once, then each 2 s, and only while the pane is visible, because each look is a tmux process. When it says that nothing is open, there is no card: the status in the session list is late then.

- **One question at a time**, with radio buttons or checkboxes, and "Something else" with a text field. In a single select, own words take the place of an option. With several questions the card says "2 of 3" and has Back and Next. A tap on the option of a single select goes on by itself, but nothing sends by itself: "Send answer" comes with the last question. For 400 ms after a tap went on, the next one does nothing, so that a double tap answers one question only.
- **Keys**, while the card has the focus or nothing has it: a digit chooses that row, as in the terminal, and Cmd+Enter or Ctrl+Enter goes on or sends. In a field a digit is text, but the empty message field of the chat counts as no focus: it gets the focus when the chat opens, and it cannot send while the agent asks.
- **An answered question is one row**, "question → answer", with the options behind it (`answeredQuestions`, `AnsweredRow`). A long question gives way to the answer. Claude only: a refusal, and a dialog with a question that has no answer, keep the whole text. The find looks in the row, not in the options.
- **The question stands on the page once.** While the card is open, the transcript hides the same words (`isOpenQuestion`). A call that Claude itself refused (`<tool_use_error>`) is never shown.
- Characters that do not show or that change the direction of text are written as `\u202e`.
- **An answer is for one prompt id.** The choices are held by that id (`sessionStore.ts`), so they outlive a change of view. A new id starts empty, and its button does nothing for 600 ms: a double tap must not answer the next question.
- **The CLI presses the keys** and checks the screen before each one. -> See: [prompts.md](../../cli/prompts.md#answer)
- A refusal says "Not sent" with the reason, and the choices stay. An answer that was lost with a restart of the server says "Not confirmed"; to send again is safe. After `partial` or `unknown`, only "Open Terminal" is left. When its card is gone, a line above the input or above the next card says that the answer is not certain, until the next message or answer.
- Without `answerable`, the questions are shown but disabled, with the reason: somebody began in the terminal, a subagent asks, or the screen does not match. When it is not known what the screen shows, the card has the notice of the session.
- Codex goes on without an answer after 2 minutes. In the last one the card says how much time is left. When a narrow terminal cuts that time off, the question needs Terminal.
- The card is at most 60% of the visible height and scrolls inside; its buttons stay in view. Rows are at least 44 px high.
- Trust questions are answered in Terminal.

## Questions beside the work

Codex by default asks with a tool that does not stop it (`request_user_input_async`): no dialog opens, the status stays `processing`, and the next message of the user is the answer. `AsyncQuestion` draws the choices in the transcript. -> See: [prompts.md](../../cli/prompts.md#question-tools)

- **One question** has its options as buttons below the text. The list of the options in the text is hidden while the buttons are there, but only when the text is exactly the question and that list. A tap sends the label as a normal message, and the draft stays. Own words, and a question with no options, use the composer.
- **Several questions** in one call are one form in the place of the text, with the fields of `PromptCard`, and go out as one message: each question as a quote, then its answer. The first message settles all of them in Codex, so one message for each would lose the rest.
- **Only the newest open question has choices** (`openQuestion`). It is over when a user message, a reply to it in the terminal or an interrupt comes after it in the log. It is not over at the end of its turn: the terminal drops it then, but the agent takes a late answer, which starts a new turn.
- **No answer goes out twice.** The buttons are disabled while there is a sent message that the log does not show, a dialog is open, or the log is not current. After a refusal they can be tapped again, and the label does not go to the draft. When it is not known if the answer arrived, its bubble says "Not confirmed", and the choices stay disabled until the log shows the answer or the user dismisses the bubble.
- **The agent wrote the options**, so what is sent is what the button shows, with hidden characters written as `\u202e`. An option that starts with `/` or `!` would be a command, and one that is the path or the file URL of an image would be attached. So only a label that starts with a letter or a digit and has no `.` and no `%` goes out alone. All others go as `Answer: …` under a quote of the question, as in the form. The CLI pastes each line, and each 500 characters, by itself, so each line has its prefix and at most 400 characters.
- While the user reads further up, the choices stay in the frozen list, and an answer that is not shown yet disables them.

## Permissions

`PermissionCard` shows a command, a new file or an edit of Claude, or a patch of Codex that waits for approval, with the folder, the description, the kind of the subagent, and the warning of the TUI.

- **All of the text is there, and the buttons come after it** in the same scroll area, so a long command is passed before "Allow once". The card has at most 60% of the height.
- The buttons are "Allow once" and "Deny", never "always". No button takes the focus and no key is bound. They do nothing for 600 ms after the request appears or becomes answerable.
- **Words with a denial.** Text that the user types into the empty composer while the card is open changes "Deny" into "Deny and send": the text becomes a sent message at the tap, its request goes out when the denial has arrived, and it returns to the draft when one of them fails. After a reload in between it is "Not confirmed". A command (`/`, `!`) stays in the draft. A draft or an image from before the card stays, also when the user goes on with it.
- "Deny stops the current turn" is not there for a subagent: only its one call is denied.
- Without `answerable` the card has the text, the reason and "Open Terminal": for example, a small terminal hides a part of the command. A kind that Chat does not know has the notice of the session and the reason, also when only the server knows it because it is newer than the page (`fetchPrompt`).
- Sending, refusals and doubts are as for a question (`useReply.ts`). -> See: [prompts.md](../../cli/prompts.md#permissions)

### Plans

`PlanCard` is the card of a plan of Claude or Codex. It does not repeat the plan when the last text of the chat above is the same. Else it shows the plan of the request: when Claude changes the plan file and asks in one step, its log has the plan from before the change (2.1.358), and the chat then keeps that one.

- **Approve**: Claude then asks before each edit.
- **The other row that approves** lets the edits run: auto mode, auto-accept, or no permissions at all. It is a plain button with the words of the terminal, short in a narrow chat, and only there when the terminal shows a row that yaco knows. It has no shortcut and never the first focus.
- **Refuse** stops the turn. With a text in the field, "Ask for changes" is the only answer: it refuses the plan and gives Claude the text, at most 500 characters. The text is kept as the choices of a question are.
- The plan of Codex has "Implement" and "Stay in Plan mode", and no field: after the second one the composer takes the message that changes the plan.
- Without `answerable` the card has the reason and "Open Terminal". -> See: [prompts.md](../../cli/prompts.md#plans)

## Pickers

| Typed | List |
|---|---|
| `@` at the start of a word | files and folders below the working directory of the session |
| `/` at the start of the draft | commands and skills |
| `/` at the start of a later word | skills. A second `/` makes it a path, and the list closes |
| `$` at the start of a word, only if skills of the provider start with `$` | skills. `$HOME`, `$5`, `$(pwd)` and `$?` are shell and open nothing |

A command or skill matches when its name holds the typed text as one piece; the start of the name or of a word in it comes first. The exact name of a built-in command lists no other entry. Enter on a complete word, or on a text with no match, sends.

A choice puts the token of the provider and one space in the place of what was typed. All text behind the caret stays: Chinese has no space that ends a word there. It never sends. Thus `/rev` and the skill `code-review` give `/code-review` in Claude and `$code-review` in Codex. A file is `@path` in Claude and `path` in Codex, in quotes if it has a space. The tokens, skills and commands come from `GET /api/sessions/:handle/composer`; the UI has no rule for a provider.

- **Keys.** Up and Down move, Enter and Tab choose, Escape closes the list for that word. With an open list, Enter sends only a complete word, also not with Ctrl, Cmd or Alt, and Tab does not take the suggested reply. A key that an IME uses does nothing in the list. A tap chooses also during a composition, because a phone keyboard composes each word.
- **When it opens.** Only for text that the user types. A draft that comes back, a recalled prompt or dictated text opens nothing. It closes when the caret leaves the word, or stands right behind its sign, or the input loses the focus. Without a match there is no list, and Enter sends.
- **Phone.** A tap on a row does not take the focus, so the keyboard stays open. The list covers the transcript above the composer and does not move it. Its height is at most 45% of the chat, which follows the keyboard.
- **Data.** `usePicker` reads the catalog each time that the input takes the focus, and the files each time that a file list opens. The last answer is shown until then.

**Prompt history.** Up in an empty draft gives the previous prompt of the session, Up again an older one. Down goes forward, and after the newest the draft is empty. The prompts are the `user` items of the pages that are loaded. In a draft that the user wrote or changed, or with the caret inside a recalled prompt, the arrows move the caret.

## Images

Paste, drop or choose an image. On a phone the button offers the photo library and the camera. Each image is a thumbnail above the text and can be removed before the send. A message can be images only.

- **Limits.** PNG, JPEG, GIF and WebP, known by the content; 10 MB for each image; 5 for each message. The error says what was refused, and the draft stays. The file input names these types, so that an iPhone converts its HEIC photos to JPEG.
- **Where they are.** An image goes to the server when it is attached (`POST /api/uploads`), and the draft keeps its name there. **The server deletes it after 24 hours.** A send with a deleted image is refused and says so. The pictures of a sent message come from the log of the agent then.
- **How the agent gets them.** The terminal gets the path of each file as a paste of its own, and the TUI makes an image of it. This needs no clipboard and no graphical login, unlike a paste in the terminal view. -> See: [../../cli/providers.md](../../cli/providers.md#images)
- **Reload.** The images of the draft and of the sent messages stay (`yaco-chat-images:<handle>`). A reload during an upload loses that image, and Chat says so. If the storage of the browser is full, Chat says that a reload loses the images.
- **Send.** Send waits for the uploads. If a send fails, text and images return to the draft. If the agent did not take an image in 20 s, the message can also be in the input box of the terminal; the next send says so.
- **In the transcript.** The log has the pictures of a prompt, and a mark such as `[Image #3]` in the text for each. The transcript shows them as thumbnails above the text (`images` of the item, `chatImageUrl`), so the change from the sent bubble to its record moves nothing. The marks at the end of the text are left out, the others are labels. A picture that the server refuses shows its name. A sent message settles on a record with the same words and as many marks. One that starts with `/` and has an image is not a command. The prompt history recalls a prompt without the marks.
- **Large.** A click on a thumbnail opens `ImageDialog`, fitted to the window. A click there shows the real size, and the dialog scrolls.
- **Any other file**, by paste or drop: it goes to the server (`POST /api/uploads/files`) below its own name, without spaces and other characters that need quotes, and the draft gets its path. The agent reads it itself. It has the limits of an image, and the server deletes it after 7 days. The button takes images only: its list of types makes an iPhone convert HEIC. A dropped folder is refused.
- **Paste of a table cell or rich text** often has a picture too. Chat takes the text.
- **Drop.** The whole chat is the target. While Send is disabled for the status, a drop does nothing.

## Dictation

The mic next to Send records without a tray. The text goes into the draft and is never sent by itself. If voice is not available, the pane has no mic, and the mic of the top bar is disabled.

| Take | Foot row |
|---|---|
| none | the session status or the suggested reply; the mic |
| starting, recording, transcribing | Cancel at the left, the time and state; at the place of the mic a red check, "Finish recording" |
| failed | a row above with the reason; Retry only when the audio is there; dismiss |

The Stop of the agent stays in the row during a take. It is a gray square, so that the two are not confused.

- **There is one voice.** Chat uses the `useVoice` of the app with the surface `chat`. A chat take is bound to a session, not to a pane, and `App` owns the hook. So a take goes on when the user changes the session, the view or the project, and its text goes to the session where it began, also after a rename of that session.
- **Each composer shows the take**, with the session name if it is not its own. It can be finished or canceled from there.
- **All mics of a pane in Chat do the same**: the mic of the phone header, the mic of the top bar and F5. `useWorkspaceVoice` changes a terminal target into a chat target. Insert in the compose tray also writes to the draft when the target pane is in Chat. A take for a terminal also follows a rename of its session.
- **Place of the text.** `dictation.ts` keeps the caret by session, so that it is known when the composer is not mounted. The spacing rule is `lib/spliceText.ts`, shared with the tray. While an IME composes, the text waits for the end of the composition.
- **Phone keyboard.** The mics do not take the focus, and an insert sets the caret only in an input that has the focus. So a tap does not close or open the keyboard.
