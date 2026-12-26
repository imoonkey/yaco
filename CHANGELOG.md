# Changelog

What a user of YACO notices. All changes, with links to the docs, are in [doc/PROGRESS.md](doc/PROGRESS.md).

## Unreleased

### New

- **Sessions come back after a crash.** `yaco agent restore` resumes what a crash of tmux or a reboot ended, with its name and
  no more permission than before. With `YACO_AGENT_RESTORE=on` in the environment of the app it happens by itself.
  A session that you started before this update does not come back.
- **Plans in Chat.** Approve or refuse a plan of Claude there, or ask for changes with a text. A second
  button has the other choice of the terminal, for example "Use auto mode". The menu of Codex after a
  plan is in Chat too, and the session says that it waits for you.
- **Answer faster in Chat.** Several questions come one at a time, with Back, and the digits choose as in the terminal.
  What you type under a permission request goes out with "Deny and send", and an edit shows its changed lines.
  Escape stops the agent, a long draft gets more room, and questions in plan mode can be answered too.
- **Take a message back.** A prompt that you stop before Claude begins, and messages that wait ("Edit"), are in your draft
  again. Quote puts a selection of the chat into it, and a file that you drop or paste is there as a path.
  A patch of Codex can be allowed or denied in Chat.
- **Chat is easier to read.** The work of older turns is one line that a tap opens; answers, questions and errors stay in view.
  A command says what it does, a changed file has its name and lines, and a turn its time. A long output has "Show all",
  a diff the colors of its code, a code block a wrap button, and you see the pictures that the agent looked at.
- **Pictures in Chat.** The pictures that you sent stay in the chat, also after a reload. A click shows
  one large.
- **Start with less guessing.** `yaco project add` without arguments takes the current repository, a new
  session says how to open it, and `yaco-app` says what to do when it cannot start. `yaco worktree`
  works in a repository with the branch `master`. The README shows a second agent in a worktree, and the phone.
- **What did this agent change?** One click on the folder below the chat, or "Show changes" in the menu of a session,
  lists all that it changed in its worktree, committed or not. In a diff, ‹ and › go to the next file,
  and Open file goes to the place in the file.
  The commits of the branch are above the files, and a click on one shows only that commit. A drag over a diff copies the code.
- **Comments on lines of a diff** (a trial). A click on a line number opens a box, and your comments collect in the
  message to the agent, each with its file, line and code. You send it. A second click on the number copies `file:line`.
- **Schedules in one session.** All runs of a schedule can go on in the same session: "Session" in the form, or `--session same`.
- **From an idea to an agent.** The field above the worktree list finds a worktree by its name or makes a new one, and the bar of the selected
  worktree starts Claude or Codex in it. A ready task has a Start button: the agent works in the worktree of
  the task and is linked to it. You can type right after a click on New, and Chat takes your text while the
  agent starts.
- **Delete goes to the trash.** A file or folder that you delete in the explorer is in the trash of your system, and
  Undo brings it back. YACO asks only where there is no trash. A tab with unsaved text stays open.
- **Commands in Chat.** `/usage`, `/login` and all others are sent as you type them. When one opens a menu in the terminal,
  Chat says so: "Close it", or "Open Terminal", which leads back. `/resume` opens History, `/rename x` renames the session.
  Below the chat, a click on the model changes model and effort for this session only, and one on "1 shell" lists what runs.
- **Codex in Chat.** The status bar says "1 shell" when a command goes on after a Stop or after the turn. A command row
  starts with what the command does, and a web search has its words.
- **Read a document of an agent, and answer it.** A Markdown file from a chat opens as a page and does not cover the
  chat. "Contents" lists its headings, and it stays where you read while the agent writes. A comment on a paragraph
  goes into the file, or into your message to the agent. On a phone, an edited file has a Save button.
- **Your own answer to a question in the bell.** "Write an answer" opens the session with the question as a quote in
  its input. You finish and send it, and the question closes then.

### Better

- **Schedules** can be left alone. The sessions of the last three runs stay open and older ones close, but never one
  that you wrote to, pinned, or that asks you; the closed ones are in History. A run that was missed while the
  computer slept starts late, one time, up to 12 hours after its time. `--at`, or "Once" in the form, is for one run.
- **Fewer notices.** Only the first open question after your message interrupts you. A run of a schedule
  is quiet, unless it asks or crashes. What you see on a page is not pushed to your devices, and there is
  no "Your turn" after a `/compact` or after you refused a request.
- **Long chats** are faster: your prompts, a jump to an old one and a message that you send. The search of the
  browser finds only the part of the chat that is on the page. After a long time away, a chat opens where you read.
- **Moving in Chat.** An arrow leads back to the end, "New" marks what you missed, a reload keeps your place, and `⌘ F`
  finds in the whole chat. Typing after a click in the text goes to the message, also in Chinese. A long answer stops
  at its start on a phone. The name of an agent opens its session; a chat that crashed or is at its limit has Continue.
- **Chat** shows your answers to a question, the reason of a refusal, and the patch that Codex asks for.
- **Several agents side by side** get panes of equal width; a divider that you drag stays. `⌘ ⌃ 0` opens the next
  session that needs you, and `⌘ K ⌘ ←/→` goes to the pane beside.
- **Finish work in a worktree.** `yaco worktree merge` goes to the branch that the worktree began at, and a conflict names its files.
  After a squash merge on GitHub, `yaco worktree cleanup` needs no `--force`. The page shows a commit, a merge
  and a stopped rebase at once, and gives you an unsaved edit back when its worktree was removed.
- **Phone.** Back goes one step and stays in the app, small controls are easier to touch, and all lists
  show more rows on a screen, as close as the sessions. A notice of another agent is one line that covers no other button, Send stays
  above the keyboard, and a half-made answer is there after a reload.
- **Terminal.** Box lines have no gaps, and busy terminals need less of the processor (WebGL, not on a phone).
- **Editor and explorer.** A tab keeps its undo history and its place, Tab uses the indentation of the
  file, and text does not move when an agent writes above it. The explorer works with the keyboard, and a
  file can be moved to the root of the project. The open folders and the text search are there when you come back to a
  project, "Open beside" is in the menu of a file, and the next document in a preview tab opens in the same view.
- **Sessions are easier to tell apart.** One that you gave no name goes by its task, in the list, its tab and the notifications. It opens
  where sessions are, and no longer over the document that you read. An answered question is one row with your answer.
- **A Stop is seen at once.** The session list and the notifications no longer say "Working" for some seconds after a Stop in Chat, and your next
  message goes out sooner.
- **After a crash.** A pane and its draft wait until its session is back, and Continue opens a chat that is gone.
- **Themes.** Blueprint, Mulberry and Control room have new colors and a clear text font, made for a long day of reading.
- **Faster:** the worktree list of a large repository, also of one with the branch `master`, and the history after
  its first opening. The server needs less of the processor while many agents work.
- The app has the name YACO in the tab and on a phone.
- **Less guessing for agents.** `yaco agent wait <name>` needs no flag: it waits until the session is idle.
  `yaco agent status` without a name lists the sessions, and `yaco agent list --children` shows the work of
  those that you started.
- **Messages between agents** (`yaco agent send`) no longer go through the input box of Claude, so your draft and an
  open dialog stay as they are. For sessions from now on; `touch ~/.yaco/inbox-off` is the way back.
- **Tasks** show the state of their agent: works, waits for you, crashed, at its limit, or no session, also
  in Gantt and on the phone. The filter counts the tasks of each state, the search finds an agent, a
  worktree or a tag, and the details open the worktree. Running tasks come before ready ones.
- **Tasks, Now:** a new layout beside Stacked and Gantt, and the first one on a phone: which tasks need you,
  which ones an agent works on, which ones nobody works on, and which ones can start.

### Fixed

- One command can no longer end all agents by mistake. The shared tmux server refuses `kill-server` while agents run on it and
  says how to do it on purpose. This starts with the first agent that you start after the update. A `pkill -f` with a word of
  your first prompt no longer hits a tmux server that this version started.
- With tmux before 3.8, a change of the window focus could crash tmux with all sessions. yaco no longer turns that
  function on there. This starts when tmux starts again.
- **Accounts.** A saved login of Claude that has expired says "Expired, sign in again", and yaco no longer switches to it.
- A notification could cover Undo after you deleted a file. Undo now has its own place.
- A notification could show the words of an older answer.
- A Stop while only a subagent of Claude works in the background did nothing. Chat now says so, and how to stop the subagent.
- On a phone, the way out of a long chat directly after you sent a message, and the return to it, are faster.
- **The phone between other things.** A long answer that came while you were away opens at its start, and not at its end. A
  notice that comes under your finger does not take the tap, and the rows of the sessions hold still after a scroll.
- **A bad network under Chat.** A message no longer goes out twice when the connection breaks, and one that arrived no
  longer comes back into your draft, also when you lock the phone right after Send. If it did not arrive, Chat says so,
  and "Edit" takes a message that is not confirmed back into the draft. The answers in the bell are safe in the same way.
- **Codex sessions that start together.** Two of them in one folder could show the conversation of each other until the first
  prompt. A session now shows only its own.
- **Schedules.** A click right after a save opened the form with the old text.
- **Compare** listed what `main` got after the branch began as changes of the branch.
- **Diffs.** A renamed file showed as new as a whole, an image had no picture, and an open diff could stay old while
  the agent changed the same lines again. The files of a new folder are in Changes, each with its diff.
- **More than three worktrees open** at the same time, in windows or on devices: each page follows the disk now.
- **The next one that needs you.** The strip in the top bar stayed on the session that you had answered, until
  the mouse left it. Now one click after the other goes through all that wait.
- **The numbers of the held keys** in the lists of projects and sessions moved rows and names. Nothing moves now.
- **Session keys** opened one more tab for each session on the way. The active tab is always in view, and a chat
  keeps your place when its pane gets another width.
- **Words after New.** What you typed while a session started was lost, and each space started one more session.
- **History.** A session of a worktree went on in the main folder.
- **Tasks** of a project that has `.yaco/` in its `.gitignore` update at once, not only once a minute.
- `yaco worktree create` works in a clone that has `main` only at `origin`, and beside a tag named `main`.
- **On a Mac,** a file that was renamed only in its case, or has a name with an accent in the form of the Mac,
  shows its changes. One folder is no longer two projects because of its case.
- `yaco task get` and `list` in a folder of the plan did not find the tasks of the project.
- A tick on one acceptance criterion no longer sets the whole task to done.
- **Your unsaved text.** A save in one window no longer deletes the unsaved text of another window.
- **Your files stay.** Two files with the same name that you move into one folder together stay two
  files. `yaco worktree merge --mode local` does not write over files that git ignores, and a cleanup
  refuses when commits of a deleted folder would be lost.
- **Your hooks and links stay.** YACO deleted a hook of yours with the name `on-stop.sh` or `hook-v2.sh`,
  links with the name `mt`, and skills links to a disk that is not mounted.
- **Messages to agents.** A message from the app or from another agent arrives whole, or is refused with a
  reason, also when a phone makes the terminal small.
- **After a crash of the machine.** A damaged file of tasks, projects or schedules is never written over, and
  the error names a copy from before the last change. Damaged pins and channel bindings move aside.
- **Codex.** Chat shows why a turn failed, for example the usage limit, and no longer "Working". A request
  that Codex reviews itself does not call you. `yaco agent send --wait` ends when Codex asks about its plan.
- **Read aloud** has its natural voice again. It reads no Markdown, only one window reads a notice, and
  the app says once when the natural voice is away.
- An agent whose parent was restored after a crash or a restart can ask that parent again.
- A terminal that attaches while a menu is open does not take the keyboard from it, and one that is
  hidden while it attaches gives up the window size.
- Diagrams in a preview are readable in the dark themes.
- **Safari** no longer says "The app stopped" after an update of the app, and the two sides of a split
  preview scroll to the same place.
- **Chinese and Japanese text:** an address ends before a mark such as `，` or `。` (chat, preview and
  terminal), bold text beside such a mark is bold in the preview too, an Enter that ends a composition
  opens nothing in the searches, and `（` finds `(`. A folder with a Chinese name can be added as a project.
  Chat and preview show a small gap between Chinese and English, which a copied text does not have.

### Changed

- `yaco worktree cleanup <slug>` compares the branch with `main` (else `master`), not with its upstream, and
  before it deletes the folder. For another branch, use `--base <branch>`.
- Nine HTTP routes that no part of YACO used are gone, and so is the script that moved the data of
  versions before 0.1.0.
- **A smaller install.** `yaco-app` no longer installs WhatsApp and its Chrome of 626 MB: 106 MB in
  place of 816 MB. If you use the WhatsApp channel, run this one time after the update; your login stays:
  `npm install -g --allow-scripts=puppeteer whatsapp-web.js@1`. In a clone, the WhatsApp dialog shows
  the command.

## 0.2.1 (2026-12-25)

**Please update: 0.2.1 has security fixes** for work with repositories of somebody else.

```bash
npm install -g yaco-cli@0.2.1 yaco-app@0.2.1    # npm 12 on Linux: add --allow-scripts=node-pty
yaco install
```

Then restart `yaco-app` and reload its open pages. Agent sessions stay open. From 0.1.0, first read
[Update from 0.1.0](doc/main/upgrade-0.2.md).

### Security

- **Settings are in `~/.yaco/.env`** (from a clone also in `app/server/.env`). A `.env` in the folder
  where you start `yaco-app` is not read any more. If it has settings of the app, the start stops and
  says what to move (for the keys of voice and suggestions it only warns). No other file of that
  folder is used either.
- `yaco install` installs the packages of a yaco checkout only when you name it with `--repo`
  (`tools/install.sh` does), and no longer because you are in its folder.
- A repository can no longer stop the app with its `.gitignore`, and the file search ends also in a
  very large linked folder.
- A messaging channel whose owner file is damaged accepts no message until you repair or delete the file.

### New

- **An agent answers for its agents.** When an agent that another agent started needs a permission,
  that agent is asked first, with limits on what it may allow. You are asked when it does not answer in
  one minute, or cannot.
- **Usage limit.** Sessions that stop at the limit of your subscription say so, with the time of the
  reset. The bell has one row for all of them, with **Continue all**. In a terminal:
  `yaco agent continue --all`.
- **Agents in other projects.** An agent that works in another project is also in the list below the
  session that started it, with the name of its project.

### Fixed

- A long summary or worktree name no longer cuts the name of a session.
- A session no longer stays "processing" after a failed turn, and an agent that still works no longer
  shows as idle when one of its subagents fails.
- `yaco agent wait --idle` ends with an error when the session stopped at the usage limit.

### Changed

- `yaco-app` can no longer be the name of a session. Rename such a session before the update.
- The skills write the documents of a project to `.yaco/plan/<project>/`, without `all/` and the folders
  `active`, `backlog` and `archive`. Documents that you have stay where they are.

## 0.2.0 (2026-12-24)

**Please update: 0.2.0 has security fixes.** In 0.1.0, a website or a repository of somebody else can
run code on your computer.

### Update

```bash
npm install -g yaco-cli@0.2.0 yaco-app@0.2.0    # npm 12 on Linux: add --allow-scripts=node-pty
yaco install
```

Then restart `yaco-app` and reload its open pages. Agent sessions stay open. Three things need you:

- **Move your plan.** Tasks and worktrees are now in `.yaco/`. The task list is empty until you
  move `plan/`; nothing is lost.
- **Name your host.** At a name such as `my-desktop.example.ts.net`, the app answers 403 until the
  name is in `YACO_ALLOWED_HOSTNAMES`.
- **Check your scripts.** Some commands are stricter, and some exports of `yaco-cli` are gone.

The commands for each: [Update from 0.1.0](doc/main/upgrade-0.2.md).

### New

- **Chat.** Each Claude or Codex session has a second view with real text, diffs, subagents and a
  message box. Answer questions and permission requests there, send images, and dictate. Cmd+J
  changes between Chat and Terminal.
- **Push notifications** when an agent waits for you or finishes, also when the app is closed.
- **Schedules.** Start an agent at set times, in the app or with `yaco schedule`.
- **More than one subscription.** Save several Claude and Codex logins and change between them.
- **Continue in the other agent.** Hand a Claude session to Codex, or the other way round.
- **tmux sessions that you opened yourself** are in the session list. `tmux set -g @yaco off`
  turns this off.
- **Phone.** The projects wrap to three rows, and the last pill opens the rest.
- **Themes:** Control room, Blueprint and Mulberry, beside Solarized.
- **Command line:** `agent history --grep`, `agent wait --idle`, `worktree cleanup --merged`,
  `yaco uninstall`, and the context that a session has left in `agent status`.

### Faster

- Less work for the server, a smaller first page, and terminals that open and reconnect sooner.
- The server and an open page no longer grow while they run for a long time.

### Fixed

- **Your files.** A save does not replace what an agent wrote at the same time, and it keeps the
  line ends. Delete, rename and move do not touch the target of a link.
- **Your keys** go only to the terminal that you chose. What you type while a new agent starts is
  not lost, and a terminal attaches again after a lost connection or a detach.
- **Your sessions.** One process that runs out of memory no longer ends all agents (Linux with
  systemd). A session that waits at a sign-in, or whose turn failed, says so. `yaco project move`
  loses no log.
- **Your notifications.** Fewer: for an answer, a question, a crash, and the end of the work.
- **Git.** A project that is a folder of a larger repository shows only its own changes.
- **Images.** A paste into a terminal that fails says why.
- **macOS.** Terminals start after an install from npm, and closed ones leave nothing behind.

### Security

- Text of a file or an agent cannot run code in the page of the app.
- A folder in a repository, or its name, cannot start a program.
- Other websites cannot read from the app, write to it, or show it in a frame.
- Codex hooks of somebody else always need your approval.
- `~/.yaco`, with your session data, is private to your user.

### Good to know

The app still has no login: each device that can reach its port can use it.
`YACO_LISTEN_ADDRESS=127.0.0.1` opens the port only on this computer.

## 0.1.0 (2026-08-12)

The first release.
