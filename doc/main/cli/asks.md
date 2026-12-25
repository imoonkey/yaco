# Questions beside the work

> `yaco agent ask`: an agent asks the user and works on. The question is a row with buttons in the bell of the app.

Code: `cli/src/commands/agent/ask.ts`, `cli/src/lib/core/agent/asks.ts`, `app/server/src/lib/asks.ts`, `app/server/src/routes/attention.ts`, `app/ui/src/components/AskOptions.tsx`

```
yaco agent ask merge-12 "Merge pull request 12?" --option "Merge now" --option "Do not merge" --else "It stays open"
yaco agent ask merge-12 --close
yaco agent ask                       # what is open
```

- **Who asks:** the session that runs the command. One that an agent started is told to ask that agent.
- **A question:** one line of at most 200 characters, up to 3 options of 40, and `--else`: what happens with no answer. The same id replaces it. At most 5 are open for each session. No hidden characters: what the user sees is what the agent gets.
- **`--final-option`** adds ", final" to the label. The app highlights the first option as the advice, but never a final one.
- **Stored** in `${YACO_HOME}/asks/<sessionId>.<id>.json`. The key is the conversation, so a restore brings the question back, and `/clear` ends it. When Claude moves the conversation to the [background](state-contract.md#a-conversation-in-the-background), the question goes along under the new id, before the state of the session gets it: a move that a crash stopped is done again. The row is there while a session of that conversation runs. When a question is filed, each question older than 30 days goes, but not those of a conversation that a session still has. So a restore after that does not bring it back. Nothing goes when the state of a session cannot be read. A damaged file is skipped, with one line in the log of the app; `--close` deletes it too.

## In the app

- Rows of type `session_ask`, below permissions, crashes and blocked tasks. They count in the badges. Their session stays "working" in the list, and the header does not name them. They make no event, no toast, no push and no history, because they are not in `buildOpenAct`.
- ✕ deletes the question: the user gives no answer. "Mark all read" of the bell or of a project leaves it.
- The row goes when the agent has the text, also when that text is the first prompt after a move to the background. A refusal (a draft in the input box, an open dialog) leaves it and gives the reason; an outcome that is not known says so.
- `POST /api/attention/answer` with `{generation, option}` sends an option, and no CLI command does it. The generation has the time of the question, so a tap cannot answer a newer one. The app has no login, so an agent that calls this route itself can answer, as it can answer a permission.
- The agent gets a message of the user: `> <question>`, then `My answer: <label>`, with the exact words of both.
- The buttons do nothing for 0.6 s after each change of the list.

## An answer in own words

- "Write an answer" is below each question, with or without options. It opens the session with `> <question>`, a new line and `My answer: ` in its input, and the cursor at the end. It sends nothing.
- **Chat:** the page writes the draft (`startAnswer.ts`). **Terminal:** `POST /api/attention/draft` runs `yaco agent send --draft`, which pastes without an Enter, under the send lock and only into an empty input box.
- **Another draft or an image in the input stays as it is.** The session opens, and a toast says why and has a Copy button for the text. The same is true for an open dialog. An input that has the start of this answer already is left alone, so a second click adds nothing. In the terminal, a draft so tall that its start is scrolled away counts as another draft.
- `earlyTyping.ts` holds the focus from the click until the input has the text. So the keyboard of a phone stays open, and what the user types meanwhile comes after the text.
- **The question closes when the message arrives at the agent**, from any view or device: the `UserPromptSubmit` hook closes each question whose quote is a line of the prompt, with some text before the quote of the next one (`asks.ts#closeAnswered`). A message without the quote, with no answer, of another agent, of a schedule or of a timer of Claude leaves it open: what does not count as a message of the user (`userAt`) closes no question.
