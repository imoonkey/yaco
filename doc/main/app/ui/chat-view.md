# Chat View

The chat of a live agent session: its provider log as native text, and a composer that types into the same tmux session.

## Owns

- The chat/terminal setting of a device and its toggle
- Transcript polling, page merge, tool groups, scroll behaviour
- The composer, the life of a sent message, Stop, the blocked card, the suggested reply
- The `@`, `/` and `$` pickers and the prompt history
- Dictation into the draft

## Does Not Own

- The skills, commands and tokens of a provider (see [../../cli/providers.md](../../cli/providers.md#composer))
- The log parser and its record tables (see [../../cli/providers.md](../../cli/providers.md#chat-transcript))
- The routes (see [../backend/routes.md](../backend/routes.md))
- Audio capture, transcription and the compose tray (see [../frontend/hooks.md](../frontend/hooks.md#usevoicets-510-lines))
- The terminal view (see [workspace/sessions-and-terminal.md](workspace/sessions-and-terminal.md))

## Related Code

`ui/src/chat/`, `ui/src/workspace/panels/TerminalPanel.tsx`, `ui/src/workspace/GroupTabBar.tsx`, `ui/tests/e2e/chat-view.spec.ts`, `ui/tests/e2e/chat-pickers.spec.ts`, `ui/tests/e2e/chat-voice.spec.ts`

## View Setting

`localStorage['yaco-agent-view']` holds `chat` or `terminal` for the device. If it is not set, a mobile layout shows Chat and a desktop layout shows Terminal. All agent panes change together.

The toggle is in the pane header on mobile and at the end of the group tab bar on desktop. A shell session has no chat, so it has no toggle and is always a terminal.

Only one of the two views is mounted. A pane in Chat has no tmux client, so a phone does not resize the TUI under a desktop viewer. For the same reason, a pane in Chat waits for the session list before it mounts a view: it does not know yet if the session is a shell.

## Transcript

`useChatTranscript` polls `GET /api/sessions/:handle/chat`: each second while the session is `processing` or a sent message waits, else each 4 s. It stops while the pane or the document is hidden, and reads at once when it is visible again. A pane has one request at a time. A failed request keeps the items, shows "Reconnecting…" and is tried again after 4 s. Older pages are read while the start of the list is near; each round reads the new items too, so a history that cannot be read does not hold up the replies.

**Merge rule.** A page is appended when its `logId` is that of the page held and its `start` is the offset that was asked for. If not, it replaces everything, and the list starts new: scroll, freeze and open rows are those of one content. This one rule covers `/clear`, a resume, a truncated log and a long sleep.

**Tool groups.** Consecutive tool calls are one collapsed row, for example "Ran 6 commands, made 3 edits". Closed, it is grey and gives only the counts. It opens to its calls, and a call opens to its input and result. A group of one call opens directly to them. Open rows are kept by call, because an older page can extend a group at its top. A result is matched to its call by id, and is dropped if the call is not loaded.

**Markdown.** Agent text can quote fetched web pages, so it is untrusted. `chatMarkdown.ts` uses its own `Marked` instance with the HTML tokenizers off: a tag in the source is text. Links open in a new tab and only for `http`, `https` and `mailto`; others show their label. Text that nests too deep to parse is shown as it is. An image is shown as a link, because its URL would otherwise load without a click.

## Scroll

The scroller is a reversed column (`flex-direction: column-reverse`) with one child that holds the items in normal order. The browser then holds the bottom, and an older page added at the top moves nothing.

- **Frozen tail.** When the user scrolls away from the bottom, the end of the list freezes, sent bubbles included. New items show the pill "New messages". A tap on it, or a scroll to the bottom, ends the freeze.
- **No code writes `scrollTop` in a scroll or touch handler.** Such a write ends the momentum of a touch scroll on iOS. Only taps write it: the pill, and a tool row, which stays where it is and opens downward, also when that is below the visible area.
- **The foot row of the composer has a constant height.** It shows the status or a take, Stop, the mic and Send. A row that comes and goes would move the text that the user reads.

## Composer

| Session status | Foot row | Input |
|---|---|---|
| `processing` | Working… and Stop; nothing after a Stop until a message is sent | enabled, the agent queues the text |
| `idle` | the suggested reply, or empty | enabled |
| `blocked` | empty; a card above shows the reason and "Open Terminal" | disabled |
| `starting` | Starting… | disabled |
| `crashed` | Crashed (exit code) | disabled |

**The input is enabled only while `idle` or `processing`, as a safety rule.** A send ends with Enter, and Enter accepts an open permission or startup dialog. The server refuses such a send too (409).

- Desktop: Enter sends, Shift+Enter is a new line. Mobile: Enter is a new line. Enter during IME composition never sends.
- The draft, the sent messages and the Stop lock are held in memory by session (`sessionStore.ts`), so a change of view or tab keeps them. The draft and the sent messages are also in localStorage (`yaco-chat-draft:<handle>`, `yaco-chat-sent:<handle>`), so a reload keeps them.
- Stop sends one Escape and is then disabled until the status or the last item changes, or 3 s pass. A double Escape opens the rewind dialog of Claude.
- The root carries `data-terminal-surface`, so that the keyboard shrinks the layout as it does for the terminal. -> See: [mobile.md](mobile.md#virtual-keyboard)

**Sent messages.** One message at a time goes to the terminal: two sends would type into one input box. Send and Stop wait for each other too: an Escape must not fall between a paste and its Enter. A sent message is a dimmed bubble until a newer `user` item has the same text, whitespace aside. Each `user` item settles one message, but not before the answer to its request: another client can have sent the same text. If the server refuses the send (4xx), the text returns to the draft with the error. A send that fails in another way (a timeout, a lost connection) can still have arrived: its text returns too, unless the log shows it. If the agent is idle for 15 s and does not log it, the bubble says "Not confirmed. Check Terminal." and can be dismissed; the 15 s start again when the chat is mounted again. A message that starts with `/` also says that menus open in Terminal, because a TUI menu gives no `blocked` status. Codex does not log slash commands: any later record settles one that did not wait behind a turn, and one without a record says "Sent. See Terminal for the result." in place of "Not confirmed".

**Messages that wait.** A message sent while the agent works says "Queued" until the log shows it. The log cannot give the waiting text after a reload: Codex does not log it, and Claude logs none during `/compact`. So the sent messages come from localStorage, and only the device that sent one shows it. When the newest page starts after the oldest waiting message, older pages are read until that offset is covered. Before that, no record settles a waiting message, and its 15 s do not start.

| Case | Claude Code 2.1.357 | Codex 0.180.0 |
|---|---|---|
| Sent during a turn | waits for the end of a tool call or of the turn | logged at once |
| Sent during `/compact` | waits; then each is its own message | waits; then all are ONE message, which settles all their bubbles |
| Stop while messages wait | they are sent at once, each on its own | during a turn: they are in the log, with no reply. During `/compact`: all go into the TUI input box as one text |
| Stop before the first output | the prompt can go back into the TUI input box | the prompt stays in the log |

**Text in the input box of the terminal.** A send would join it. `yaco agent send` refuses instead (409), and the text returns to the draft with the reason. After a Stop, the server looks at the box once. If it holds text, Chat says so until the agent answers again or a message is sent, and all messages that waited say "Not confirmed. Check Terminal.": they can be in that box. The user sends or deletes the text in Terminal.

**Suggested reply.** Claude Code can show a next prompt as dim text in its empty input box. It is only on the screen. `useSuggestion` asks for it 1, 3 and 8 s after the session became idle, for a visible chat only, and three times at most for each idle period: each look is a tmux process. The foot row shows it while the draft is empty. A tap, or Tab in the input, puts it in the draft; it is never sent by itself. During a voice take the row shows the take, and Tab takes nothing. A pane that is too narrow cuts it off, and then there is none. Codex has no such feature.

## Pickers

| Typed | List |
|---|---|
| `@` at the start of a word | files and folders below the working directory of the session |
| `/` at the start of the draft | commands and skills |
| `/` at the start of a later word | skills. A second `/` makes it a path, and the list closes |
| `$` at the start of a word, only if skills of the provider start with `$` | skills. `$HOME`, `$5`, `$(pwd)` and `$?` are shell and open nothing |

A choice puts the token of the provider and one space in the place of the whole word. It never sends. Thus `/rev` and the skill `code-review` give `/code-review` in Claude and `$code-review` in Codex. A file is `@path` in Claude and `path` in Codex, in quotes if it has a space. The tokens, skills and commands come from `GET /api/sessions/:handle/composer`; the UI has no rule for a provider.

- **Keys.** Up and Down move, Enter and Tab choose, Escape closes the list for that word. With an open list, Enter never sends, also not with Ctrl, Cmd or Alt, and Tab does not take the suggested reply. A key that an IME uses does nothing in the list. A tap chooses also during a composition, because a phone keyboard composes each word.
- **When it opens.** Only for text that the user types. A draft that comes back, a recalled prompt or dictated text opens nothing. It closes when the caret leaves the word, or stands right behind its sign, or the input loses the focus. Without a match there is no list, and Enter sends.
- **Phone.** A tap on a row does not take the focus, so the keyboard stays open. The list covers the transcript above the composer and does not move it. Its height is at most 45% of the chat, which follows the keyboard.
- **Data.** `usePicker` reads the catalog each time that the input takes the focus, and the files each time that a file list opens. The last answer is shown until then.

**Prompt history.** Up in an empty draft gives the previous prompt of the session, Up again an older one. Down goes forward, and after the newest the draft is empty. The prompts are the `user` items of the pages that are loaded. In a draft that the user wrote or changed, or with the caret inside a recalled prompt, the arrows move the caret.

## Dictation

The mic next to Send records without a tray. The text goes into the draft and is never sent by itself. If voice is not available, the pane has no mic, and the mic of the top bar is disabled.

| Take | Foot row |
|---|---|
| none | the session status or the suggested reply; the mic |
| starting, recording, transcribing | Cancel at the left, the time and state; at the place of the mic a red check, "Finish recording" |
| failed | a row above with the reason; Retry only when the audio is there; dismiss |

The Stop of the agent stays in the row during a take. It is a gray square, so that the two are not confused.

- **There is one voice.** Chat uses the `useVoice` of the app with the surface `chat`. A chat take is bound to a session, not to a pane, and `App` owns the hook. So a take goes on when the user changes the session, the view or the project, and its text goes to the session where it began.
- **Each composer shows the take**, with the session name if it is not its own. It can be finished or canceled from there.
- **All mics of a pane in Chat do the same**: the mic of the phone header, the mic of the top bar and F5. `useWorkspaceVoice` changes a terminal target into a chat target. Insert in the compose tray also writes to the draft when the target pane is in Chat.
- **Place of the text.** `dictation.ts` keeps the caret by session, so that it is known when the composer is not mounted. The spacing rule is `lib/spliceText.ts`, shared with the tray. While an IME composes, the text waits for the end of the composition.
- **Phone keyboard.** The mics do not take the focus, and an insert sets the caret only in an input that has the focus. So a tap does not close or open the keyboard.
