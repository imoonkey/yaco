# Components

React component tree, props interfaces, and responsibilities.

## Owns

- Component hierarchy and responsibility boundaries
- Props interface documentation

## Does Not Own

- User-visible behavior specs (see [../ui/](../ui/))
- Hook implementations (see [hooks.md](hooks.md))
- State management patterns (see [state.md](state.md))

## Related Code

`ui/src/App.tsx`, `ui/src/components/*.tsx`, `ui/src/workspace/*.tsx`, `ui/src/tasks/*.tsx`

## Component Tree

```
App
└── Workspace (re-export → workspace/WorkspaceScreen)
    └── WorkspaceProvider — workspace model, contexts and commands
        └── WorkspaceScreen — voice surface, shortcuts, overlays
            ├── WorkspaceLayoutShell — picks the renderer for the viewport
            │   ├── DesktopPanelTreeLayout — recursive split / tabs / leaf tree
            │   │   ├── PanelHost → PanelFrame (SectionHeader) → a dock panel
            │   │   └── PanelGroup — one tab group
            │   │       ├── GroupTabBar
            │   │       └── PanelHost → EditorPanel | TerminalPanel | TaskGraphPanel
            │   └── MobilePanelProjection — PaneSwitch (portrait) / LandscapeNav, then PanelHost
            ├── ComposeTray
            ├── GlobalVoiceControl — desktop, portaled into the top bar of App
            ├── FileSearch — quick open
            └── ShortcutSheet

Panels (`workspace/panels/`):
├── ProjectsPanel → ProjectList
├── FilesPanel → WorktreePicker, FileExplorer | WorkspaceTextSearch
├── ChangesPanel → CompareRefPicker, GitChangeItem
├── SessionsPanel → WorkspaceSessionList, WorkspaceHistoryList
├── EditorPanel → WorkspaceEditorColumn → WorkspaceEditorArea
│   ├── ImagePreview — toolbar with zoom (+/−), fit-width (W), fit-height (H); auto-focused, scrollable canvas
│   ├── PdfPreview — `<iframe>` to raw URL; browser-native viewer (scroll, keyboard nav, zoom, search)
│   ├── VideoPreview — `<video controls>` on the raw URL (`.mp4/.m4v/.mov/.webm`); seeking uses range requests
│   ├── diff/ — (lazy) unified/split views, navigation
│   ├── MarkdownPreview, HtmlPreview
│   ├── DelimitedPreview — (lazy) CSV/TSV table; papaparse + @tanstack/react-virtual windowing + @tanstack/react-table sorting
│   └── Editor
├── TerminalPanel → Terminal (TerminalKeyBar on touch) | the chat view
└── TaskGraphPanel → TaskScreen
```

**Task system (`ui/src/tasks/`) — single graph workspace:**
```
TaskScreen — workspace shell: loads task data, owns selectedTaskId/openTaskId
│            (the one copy), keeps them and the scroll position for the next mount
│            of the tab (`taskPlaces.ts`), renders the one graph workspace + overlay detail panel. No view
│            switching.
├── TaskGraphScreen — the single workspace (SVG dependency graph, vertical scroll)
│   ├── TaskGraphToolbar — the one toolbar: layout switch (Now / Stacked / Gantt;
│   │     Gantt shows only when the viewport is wide enough — landscape phone
│   │     qualifies, portrait does not), workset filter (active/backlog/archive),
│   │     state filter with the number of tasks (of the shown worksets, without
│   │     groups), search (`/` focuses it), collapse/expand. Mobile shows the
│   │     numbers of running and blocked in the bar, and folds
│   │     workset+state into a Filter popover (each group labeled, with a divider
│   │     between) and hides the collapse controls. A switch that is on has a
│   │     neutral surface; the color of a state is only in its dot.
│   │     (There is no zoom — Stacked fits the width and Gantt scrolls.)
│   ├── (Now) TaskNowList — what happens now, in the rows, marks and words of the
│   │     Sessions list (`nowRows.ts`): Needs you, Your turn, Working, Nobody works on
│   │     it, Blocked, Can start now. A task has a row for each agent that works or
│   │     waits, and a group only such rows. A click opens the details, the search keeps the rows that match, and
│   │     the filters are not in the toolbar. The default on a phone; the desktop starts
│   │     with Stacked, and each keeps its own choice
│   ├── (Stacked) TaskGraphCanvas → TaskGraphRows (shared row renderer: section
│   │     dividers + indent guides + TaskGraphNode[] 36px width-driven cards) +
│   │     TaskGraphEdges painted between guides and cards. The SVG is sized to the
│   │     scaled layout bounds inside an overflow-y scroll container.
│   ├── (Gantt) TaskGanttCanvas → two-pane sticky spreadsheet: a frozen left task
│   │     column (sticky-left) that reuses the SAME TaskGraphRows renderer — so
│   │     cards, indent guides, and Backlog/Archive section dividers are identical
│   │     to Stacked — then a resize-handle gutter (VResizeHandle style: 3px,
│   │     sol-border → sol-accent on drag; persists leftWidth via ganttLeftWidth),
│   │     then a horizontally-scrollable time pane (sticky-top TaskGanttRuler,
│   │     TaskGraphEdges as finish-to-start links, one TaskGanttBar per row, faint
│   │     gridlines). Rows keep their `y` in both panes, so
│   │     switching modes is non-disorienting.
│   └── TaskGraphTooltip — hover overlay (title, description, progress, full
│         metadata chips: id/priority/workset/agents/tags)
└── TaskDetailPanel — shared right overlay (editable, also for archive tasks)
    ├── Desktop: slide-right overlay below the toolbar, at the right edge; left edge
    │   resizes width without shrinking the graph workspace underneath
    ├── Mobile: bottom sheet (75vh max) with backdrop overlay + close button
    ├── InlineEdit — click-to-edit with custom dropdown popover
    ├── State/Priority/Estimate/Workset row (workset is display-only, and so is the
    │   state of a group, which follows its tasks; a blocked task has its `blockReason` there)
    ├── Agents section: every linked session handle with its state and what it asks or said
    │   last; one with a session has the Open/Show Terminal action (opens/reveals the
    │   existing terminal surface for that session), the attached one is badged; handles
    │   without a session stay visible as "No session here" and are never auto-removed
    ├── Worktree section: branch name, dirty/clean status, ahead/behind counts, and Show
    │   Files, which selects the worktree in the explorer
    ├── Children progress bar (for parent tasks)
    └── Design doc link → opens in editor (file paths) or new tab (URLs)
```


Workset is a filter, not a view: the workspace receives all worksets and shows
`active + backlog` by default; archive is hidden until enabled in the toolbar.
The visible-set filter is applied before layout in `TaskGraphScreen` (drop tasks
whose workset is disabled). A filter that hides the selected task
clears the selection and closes the detail panel. A collapse of its group selects that group. An update of the tasks does
not while the panel is open: a task that an agent moves out of the filter stays. An update also
keeps the rows on screen where they are (`viewShift.ts`), except at the top.
A failed read shows its error above the graph, which then has the last tasks.

Only the rows near the view are in the DOM, with the bars, guides and edges that meet
that part, and the row with the focus (`rowWindow.ts`). The SVG keeps its full height. The
browser find (Ctrl+F) thus finds only those rows; the search of the toolbar (`/`) finds
each task by its title, id, agent, worktree or tag.

A link of the detail panel and the search go to a task through `handleNavigate`:
it opens the collapsed groups above the task, sets the workset and state filters
that hide it, selects it and scrolls to it. Enter in the search goes to the next
match; matches in a hidden workset count only when there are no others.

The keys of the graph are on `document`. `taskKeys.ts` decides which are for it:
no modifier shortcut, no text entry, and the focus on the page itself or in the
task screen. Tab and Enter need the focus on the graph or the page. The menu of
an `InlineEdit` takes its keys first. An `InlineEdit` with typed text keeps it
when the task changes, and shows the new text of the other writer below it.
Visible same-level tasks are ranked by workset (`active`, then `backlog`, then
`archive`), then groups before single tasks, then by state (`blocked`, `running`,
`ready`, `done`, `cancelled`) and title. Single root rows are as close as siblings; a
group has more room around it. Root-level backlog
and archive blocks get subtle section dividers when those worksets are visible.

Task selection is distinct from opening details. A first click selects/highlights
the task only; clicking the selected task opens the detail overlay, and clicking
the same open task again closes it. Double-click opens directly. When the overlay
is open, selecting another task switches the overlay contents to that task.

Task↔session links: a task's `agents` are durable YACO session-handle links. When a
terminal session is attached (`activeSession`), every visible task whose `agents`
include it gets a distinct solid-green linked ring (`computeLinkedTaskIds` →
`TaskGraphNode`'s `isLinkedToActiveSession`), independent of selection/search/
dependency highlight and adding **no** graph edge; a linked node stays full-opacity
even when an unrelated selection dims the graph, and a dead handle never highlights
(it can't be the active session). `TaskDetailPanel` offers Start for a `ready` leaf whose dependencies are done or cancelled and that has no live agent: the agent starts in the worktree of the task when it exists, with the id of the task as its prompt, and is linked to it. Its Open/Show Terminal action
calls `onOpenTerminal(handle)`, which `TaskGraphPanel` binds to the `clickSession`
command: focus the terminal tab of the session, or open one, and show the terminal
surface. `TaskGraphPanel` also gives `TaskScreen` `activeSession` and
`agentLooks`, on desktop and mobile. No app-server route is added; the UI only
displays links, opens terminals, and highlights.

Navigation is native vertical scroll (no horizontal infinite canvas, no zoom).
Search and keyboard navigation scroll the target node to vertical center. Gantt mode adds the one horizontal-scroll
carve-out: its time pane scrolls horizontally (bounded by makespan) while the
left task column stays frozen; Stacked stays vertical-only.

The `containerWidth` fed into `computeDisplayLayout` is the scroll container's
`clientWidth` (excludes the vertical scrollbar), measured by a `ResizeObserver`
bound through a **callback ref**, not a mount-time effect: the scroll div does
not exist while the loading pane is shown, so an empty-dep effect would bind
against a null ref and never re-run, leaving `containerWidth` stuck at 0 and
every row collapsed to the `NODE_WIDTH` floor. The callback ref (re)binds the
observer whenever the div mounts/unmounts and clears the stored observer on
teardown.

The node metadata rail (`metadataRail.ts` `buildRail`, rendered by
`TaskGraphNode.tsx`) is width-driven, not
CSS breakpoints: badges are kept in the order `agents > priority > id` as the row narrows,
so the rail collapses before overlapping the title or the right `depends`
gutter. An open task shows the state of each agent (`agentLook.ts`) with the mark and
the words of the Sessions list; a question beside the work has the mark of a wait. Where the names have no room, one mark of the most
urgent agent stays, and the title gives way to it. While the sessions are not known,
and for a `done` or `cancelled` task, there is no mark. A title that is wider than its row ends with an ellipsis (`fitTitle`). Workset is not rendered as a per-row badge because the row ordering and
section dividers carry that grouping; full metadata still lives in the tooltip
chips and `TaskDetailPanel`.

**Task data model (non-component):**
- `model/taskModel.ts` — TaskV2 types + normalizer (extends V1 with priority, agents, tags, estimate, worktree, worktreeStatus). `agents: string[]` is the canonical session-handle link list (legacy scalar `agent` is upgraded on read by `normalizeAgents`; an explicit `agents` array — even empty — wins over a stale `agent`). `WorktreeStatus` type: `{ active, dirty, branch, ahead, behind }`
- `taskGraphModel.ts` — shared `layoutRows()` core (measure + position the indented row tree, emitting non-active workset section divider metadata) feeds BOTH modes. **Stacked**: `computeDisplayLayout(..., containerWidth)` stretches rows to fill container width to a shared right edge (24px indent/level, left-side guide lines), SCC cycle detection, visible-tree semantics; `LayoutNode.width` drives card width (NODE_WIDTH=280 is a min-width floor); real `depends` edges bow into a reserved right-side gutter (DEPENDS_GUTTER) past a single global right edge; NODE_HEIGHT=36. **Gantt**: `computeGanttLayout(..., leftWidthOverride?)` returns `GanttLayout extends GraphLayout` (so selection/keyboard/search/collapse work unchanged) and adds `bars` (per-row `GanttBar` from the schedule), `ruler.ticks` (optimistic units), `leftWidth` (depth-derived auto floor, widened by `leftWidthOverride` for the resizable divider — clamped so cards never clip), and `timeWidth = makespan·PX`; FS `depends` edges are cubic, left→right only, with `originalEdgeIds` always populated.
- `TaskGraphRows.tsx` — the shared SVG row renderer used by BOTH the Stacked canvas and the Gantt left column: a `<g>` with section-divider, indent-guide, and TaskGraphNode layers (`TaskGraphSectionHeader` lives here), plus an optional `edges` slot painted between guides and cards (Stacked passes its dependency arcs; Gantt routes links in the time pane instead). One code path → the two modes' left columns are pixel-identical.
- `ganttSchedule.ts` — pure CPM schedule for Gantt mode (no React). Duration map `xs/s/m/l/xl = 1/2/3/5/8`, missing/unknown estimate → `m` (3) flagged `assumed`. Builds the internal effective-predecessor graph `E` over the filter-visible leaf set (ancestor-inherited + group-expanded deps, self-edges stripped, intersected with the visible set), runs Kahn topo on `E` (effective-cycle nodes flagged `cycle`), then forward/backward passes for `start`/`finish`/`slack`/`critical` (integer-exact slack===0; cycle nodes excluded from critical). Group rows get a summary entry (`start=min`, `finish=max`, `critical=any`). View-local: a predecessor filtered out of the visible set is dropped. `E` is schedule-internal and never rendered as edges.
- `TaskGanttCanvas.tsx` / `TaskGanttRuler.tsx` / `TaskGanttBar.tsx` — the Gantt view. `TaskGanttBar` colors each bar by aggregate state (`STATE_COLORS`), overlays a diagonal hatch (one shared `<pattern>` via `GanttBarDefs`) when `assumed`, outlines critical-path bars in accent, renders summary bars as a thin lighter span with end-cap wedges, and fills effective-`cycle` bars red (never critical-styled). Selection reuses `computeHighlight` for upstream/downstream dim while the critical chain stays prominent; hover/click reuse the same tooltip/select handlers as nodes.
- `taskGraphSelection.ts` — `Selection = string | null`, subtree-aware highlight, search, and `computeLinkedTaskIds(tasks, activeSession)` (visible tasks whose `agents` include the active session — the linked-highlight set, separate from the selection-derived `HighlightModel`)
- `hooks/useTaskData.ts` — fetch + the optimistic edit of one task (PATCH). `done` is not optimistic: the exit gate of the project runs first, and a toast says so

**Supporting modules (non-component):**
- `workspace/markdown.ts` — escapeHtml, renderMarkdown, resolveRelativePath, code highlighting, heading slugification, plus `loadMermaid()` lazy-loader (memoized dynamic import; `MarkdownPreview` calls `initialize` before each drawing)
- `workspace/useResize.ts` — drag-to-resize hook of the detail pane, with a dynamic max
- `hooks/useWorkspaceState.ts` — composition root wiring useLayoutState + useFileState + usePersistence
- `hooks/fileStateMachine.ts` — explicit file state transitions (clean→dirty→saving→clean, clean→conflict) via `fileTransition(state, event)` pure function
- `lib/theme.ts` — `getTheme()`, `setTheme()`, `toggleTheme()` for dark/light mode switching via `data-theme` attribute + localStorage
- `lib/editorTheme.ts` — CodeMirror `EditorView.theme()` + `HighlightStyle` using CSS vars
- `lib/formatTime.ts` — `formatRelativeTime()` for relative timestamps in History tab
- `lib/diffGutter.ts` — CodeMirror diff gutter extension, inline hunk popup with word highlights, badges, nav, Show more
- `lib/parseDiff.ts` — unified diff parser → `ParsedFileDiff` with canonical `DiffRow[]` per hunk (wraps `parse-diff` + `wordDiff.ts`). Skips word-level diffing for diffs >500 changed lines.
- `lib/wordDiff.ts` — word-level diff via `diff` package (`computeWordDiff`, `pairChanges`), exports `DiffRow`/`DiffSegment` types. `pairChanges` accepts `skipWordDiff` flag.

## App

**File**: `ui/src/App.tsx`

Single-workspace shell. Manages project selection, the attention feed, and browser notifications. Renders one `<Workspace>` keyed by active project.

**Props**: None (root component)

**Responsibilities**:
- Project selection and ordering (project list lives in workspace sidebar)
- Desktop header bar with the `NextUp` strip, the `UsageQuotaRail`, notification bell, channels, theme, voice, and clock controls
- Mobile chrome nodes handed to the workspace: the notification bell and the `MobileUsageIndicator` (icon + bottom sheet over the same `useUsage()` state)
- Keyboard shortcuts: `Cmd+1` through `Cmd+9` for project switching (holding `Cmd` reveals index hints in `ProjectList`)
- Server-projected attention feed via `useAttention` (bell sections, badges, interrupts)
- Attention routing (click toast / OS notification / bell row → project + session via `attachIntent`); derives the active-viewing target from the workspace visibility report
- Persist project to localStorage

## Workspace / WorkspaceScreen

**File**: `ui/src/workspace/WorkspaceScreen.tsx`

Multi-pane workspace with file explorer, code editor, terminal, and git integration. `Workspace` wires `WorkspaceProvider` around `WorkspaceScreen`. The provider owns the state (`useWorkspaceState`), the git and session pollers (`resources.ts`), and the command surface, and publishes them as contexts (`context.ts`). Each panel reads the contexts and renders itself through `PanelHost`.

**Compare mode**: Toggle via `GitCompareArrows` icon in Changes section header, or **Show changes** of a session. The default is `main` → `Working Tree`. State: `{ mode, base, head, result, commit, ofCommit }`, a module store in `compareState.ts`. When active, the Changes section shows `CompareRefPicker` + file list from `/git/:project/compare`. Clicking a file opens a compare diff tab (`diff:path?base=X&compare=Y`) via `openDiffTabId`. Loading shows a skeleton, and a compare that git refuses shows the reason.

**Props**: `WorkspaceProps` in `WorkspaceScreen.tsx`. `worktree`, `activeWorktree` and `onWorktreeSelect` carry the worktree's **absolute path**, not a slug.

**Responsibilities of `WorkspaceScreen`** (what is not the job of one panel):
- The one voice surface: `ComposeTray`, the voice target, and the inserts that the editor and terminal panels consume
- Global keyboard shortcuts (`useWorkspaceKeyboard`)
- The quick-open overlay and the shortcut sheet

**Worktree scope**: file and git reads resolve against `activeWorktree ?? projectPath`. **A selected worktree never changes where a session starts by itself**: the New buttons of Sessions start at the project root. Only a control that names the place starts elsewhere: the New buttons in the bar of the selected worktree, and Start in a task with a worktree. A session of History goes on in its own checkout.

### Layout renderers

`WorkspaceLayoutShell` mounts one of two renderers; both draw the panels of `panelRegistry.tsx`.

**Desktop** (`DesktopPanelTreeLayout`): the panel tree — left dock (Projects + Files + Changes), the working area (a grid of tab groups; the singleton Tasks tab opens via `Meta+Shift+T`), right dock (Sessions)
**Mobile** (`MobilePanelProjection`): four panes — Browse | Editor | Tasks | Terminal

### Modules in `ui/src/workspace/`

| Module | Purpose |
|--------|---------|
| `WorkspaceScreen.tsx` | Voice surface, shortcuts, overlays |
| `WorkspaceProvider.tsx` | Workspace model, contexts, commands |
| `WorkspaceLayoutShell.tsx` | Picks the desktop or mobile renderer |
| `DesktopPanelTreeLayout.tsx` | Desktop renderer: splits, groups, leaves, resize handles |
| `MobilePanelProjection.tsx` | Mobile renderer and its chrome (pane switch, safe areas) |
| `panelRegistry.tsx`, `PanelHost.tsx` | The panel definitions and the bridge that renders one |
| `PanelGroup.tsx` | One tab group: tab bar + the body of the active tab |
| `usePanelResize.ts` | Drag-to-resize of a tree split |
| `WorkspaceEditorColumn.tsx` | Editor pane: tab bar + breadcrumbs + editor area |
| `WorkspaceEditorArea.tsx` | Editor, split view, preview, diff, conflict banner, skeleton loaders |
| `EmptyGroup.tsx` | A group without a tab: the first steps, each with its key |
| `MarkdownPreview.tsx` | The Markdown preview: sanitized HTML, diagrams, links, scroll sync. Loads with the first preview |
| `previewBlocks.ts` | Changes the page block by block, and keeps the reading place |
| `PreviewComment.tsx` | A comment on one block: into the file or to the session |
| `ContentsMenu.tsx` | The headings of a document |
| `markdown.ts` | Markdown rendering, headings, links to files, syntax highlighting, lazy mermaid loader |
| `GroupTabBar.tsx` | mixed tab strip with editor/terminal tabs, tab context menus, direct split icons, Split menu, drag-reorder |
| `PanelFrame.tsx` | framed panel chrome; rightmost dock grip is the drag source and Reset-layout context menu |
| `WorkspaceSearch.tsx` | File search modal, recent files section |
| `WorkspaceTextSearch.tsx` | Full-text search with result cap banner |
| `PanelSearchBox.tsx` | Shared panel search input used by text search and Sessions search |
| `ShortcutSheet.tsx` | Keyboard shortcut cheatsheet (? key) |
| `WorkspaceSessionList.tsx` | SessionItem with status dots (processing/starting/idle/blocked) + blocked reason badge + parent collapse toggle + three-tier row emphasis (closed / open in a terminal / focused terminal, by blue-wash depth + inset left accent bar) |
| `WorkspaceHistoryList.tsx` | History tab items |
| `useWorkspaceSessionSection.tsx` | Session tab/search state, list rendering, drag, resume, history JSX |
| `useResize.ts` | Drag-to-resize hook |
| `ResizeHandle.tsx` | VResizeHandle + HResizeHandle (the gap between two panes, or a line inside one) |
| `WorkspaceSidebar.tsx` | GitChangeItem component — status pill badges, a `.list-row` |
| `CommitList.tsx` | The commits of a comparison: a click shows one of them |
| `CompareRefPicker.tsx` | Vertical two-row ref selector (base/compare) with swap animation, opens RefSearchDropdown |
| `RefSearchDropdown.tsx` | Search-first ref picker dropdown — filter tabs (All/Branches/Tags/Commits), fuzzy search, grouped sections, keyboard nav, relative dates + author on commits |
| `../components/WorktreePicker.tsx` | Files-panel worktree selector, mirroring the Changes "Compare ref" behavior (§P2…§P2e). The non-default state is APP state (`activeWorktree`), not a UI mode: **PRIMARY active + closed → nothing renders**; **a NON-PRIMARY worktree active + closed → a persistent indicator box** renders atop the Files body AT ALL TIMES (tree AND search mode — it scopes both) showing the branch + dirty/ahead-behind, a New button for each agent (`onStart`, starts in that worktree) and an `X` that REMOVES the worktree (`onSelect(null)` → primary, like Compare ref's exit-to-default). The picker renders **INLINE in the panel body** — an accent box (`borderTop: 2px var(--sol-accent)`, tinted bg, `mx-1 mt-1 rounded-md`) like `CompareRefPicker`, pushing the file tree down — NOT a floating overlay. **OPEN** (header `GitBranch` toggle on, any state): the box wraps a `role="listbox"` of git-sourced worktree rows (mono branch without `task/`, `primary` chip, session count, `merged` or ahead/behind, dirty dot, `Check` on the canonical active row), in the order: primary, with a session, not merged, merged; selecting a row → `onSelect(id|null)` + close. For a non-primary worktree the indicator row stays ABOVE the list while open, so its region/chevron is always a non-select close path — the only one in search mode, where the header has no toggle. The header toggle (any state) or clicking the indicator (a real `<button>`) opens the list. Open/close state lives in a module store in `FilesPanel.tsx` (header/body are PanelFrame siblings), mirroring ChangesPanel's `compareSlot`. There is NO header X (the toggle closes; removal is the indicator's X). Inline rendering needs no `DialogShell` and no `position:fixed` — closing never restores focus to the header button, so a stray Enter cannot open it again. The session count is the sessions with a `sessionPath` in that worktree. `merged` (not for primary) means that the main branch (`main`, else `origin/main`, else `master`) has all commits of the branch and more (`ahead` 0, `behind` > 0); it does not show while a session works there or before the sessions are known, so a new worktree does not look finished. It is a label: `yaco worktree cleanup --merged` has its own, stricter rules. The field above the list narrows it by name and branch. Enter opens the first match, which has the hover color; with no match it makes a new worktree of that name, as **Create** always does (`hooks/useNewWorktree.ts`; spaces, `_` and capitals become a slug). Its state is kept for each project in the module, because the panel unmounts at a change of the pane on a phone. The worktree is selected when the list has it (`useActiveWorktree` takes back a selection that is not in the list), and only if the list is open and the selection is still that of the click; else a toast says that it is ready. A toast also says when the worktree or its branch was there before. A failure keeps the name and shows the reason below the field, or in a toast when the list is not on the screen. |
| `SectionHeader.tsx` | Shared collapsible section header (uppercase, ARIA expand) |

## FileExplorer

**File**: `ui/src/components/FileExplorer.tsx`

Virtualized file tree using react-arborist. Wrapped in `React.memo` to prevent re-renders from parent state changes during typing (props are stable between SSE events).

**Responsibilities**:
- Tree rendering with file-type icons and git badges
- Gitignored entries rendered dimmed (muted color + 50% icon opacity)
- Drag-and-drop file/folder move
- Context menu (right-click on desktop, long-press on mobile): New File, New Folder, Rename, Delete, Copy Relative Path, Copy Absolute Path, Reveal in Finder
- Inline rename (F2 or Enter) with stem-only selection (excludes file extension)
- Optimistic mutations: tree is patched locally before server call completes, reverted on failure
- Tab retargeting on rename/move: updates every editor tab's `tabId` (file + diff) across all groups, file state, selectedFilePath. An answer that comes after a worktree switch changes only the file state of its own worktree
- Selection sync with active editor tab
- Preview tab support (single-click opens preview, double-click pins)

## Editor

**File**: `ui/src/components/Editor.tsx`

CodeMirror 6 wrapper with Solarized Light theme and git diff gutter.

**Responsibilities**:
- Language detection and syntax highlighting (TS, TSX, JS, JSX, JSON, Python, Markdown, HTML, CSS)
- Save shortcut (`Cmd+S`)
- Viewport line tracking for preview sync
- Jump-to-line support
- Search functionality
- Git diff gutter indicators via `diffHunks` prop (-> See: `ui/src/lib/diffGutter.ts`)
- Auto-close brackets/quotes (`closeBrackets` + `closeBracketsKeymap`)
- Indent-on-input (`indentOnInput`)
- Code folding gutter and keybindings (`foldGutter` + `foldKeymap`)
- Active line gutter highlight (`highlightActiveLineGutter`)

## Terminal

**File**: `ui/src/components/Terminal.tsx`

xterm.js wrapper with WebSocket PTY connection.

**Responsibilities**:
- WebSocket connection management
- Solarized Light terminal theme
- Terminal palette reporting: sends resolved foreground/background/cursor colors to app/server in the WebSocket URL, and again in a `terminal-theme` message when the theme changes, so the server can answer Codex OSC 10/11/12 probes at the PTY bridge; Claude/shell pure query replays are still suppressed browser-side
- OSC 52 clipboard bridge; a copy that the browser refuses, and an inserted text above 1 MB, give a toast with a Copy button (`lib/offerCopy.ts`)
- External text insertion via `text-paste` WebSocket messages for tmux bracketed paste without auto-submit
- Touch-to-WheelEvent bridge for mobile scroll
- Ctrl/Shift modifier state management (shared with TerminalKeyBar)
- Mobile IME workaround (capture-phase input listener)
- Terminal resize handling; one cell at the right stays free, so that the last glyph is not cut
- Copy shortcut (`Cmd+C` / `Ctrl+Shift+C`)
- Close shortcut (`Cmd+W` for detach)
- Renders `TerminalKeyBar` on touch devices for special key input
- A session switch gives the focus to xterm, by the rules in [sessions-and-terminal.md](../ui/workspace/sessions-and-terminal.md). xterm instance is reused across session changes — lifecycle is keyed on `containerReady`, not `sessionName`.

### TerminalKeyBar

**File**: `ui/src/components/TerminalKeyBar.tsx`

Touch-only key bar for terminal special keys missing from virtual keyboards.

**Props**: `{ sendInput, resolveInput?, modifiers: Modifiers, onModifierChange: (m: Modifiers) => void, onOpenCompose?, onOpenCopy }`

**Responsibilities**:
- Primary row: Esc, Tab, PgU, PgD, ↵, arrows, compose launcher (SquarePen icon), copy (Copy icon), expand toggle (···)
- Secondary row (expandable): Ctrl, ⇧, ⌘ sticky modifier toggles (blue highlight, one-shot auto-clear), ^C, ^D, ^B, ^O, ^A, ^E, ^U, ^K, ^W
- Hold-to-repeat on arrow keys (400ms delay, 80ms interval)
- Dynamic arrow key resolution (CSI vs SS3 via resolveInput)
- Modifier state managed by parent Terminal component (shared with `onData` interception)
- Compose launcher: `onOpenCompose()` opens the shared `ComposeTray` (type / paste / record → Insert), the one tray for both terminal and editor.
- All buttons use `flex-1` for adaptive full-width layout

## Supporting Components

### DialogShell

**File**: `ui/src/components/DialogShell.tsx`

Reusable dialog/panel chrome that extracts shared overlay, card, animation, accessibility, and dismissal behavior. Used by ConfirmDialog, AddProjectDialog, WorkspaceSearch (FileSearch), ComposeTray, and NotificationPanel.

**Props**: `{ onClose, children, overlay?, overlayBg?, overlayClassName?, className?, style?, animation?, autoFocusRef?, dismissOnOverlayClick?, ariaLabelledBy? }`

**Responsibilities**:
- Full-screen overlay with click-outside dismissal (overlay mode) or document-level click-outside (panel mode). `dismissOnOverlayClick` (default `true`) disables the overlay click-to-close — `ComposeTray` sets it `false` so a stray tap can't drop a draft (X / Esc only).
- Card styling: `--sol-float-bg` background, border, elevation-3 shadow
- Animations: no enter animation for dialogs (instant, IDE-first), exit animation (`dialog-exit`). Panels use `panel-slide-in`/`panel-slide-out`.
- Stack-safe keyboard handling: module-level `shellStack` array ensures only the topmost shell handles Escape/Tab (stacked dialogs close front-to-back)
- Focus trapping: Tab/Shift+Tab cycles within the shell (overlay mode only — non-overlay panels don't trap to avoid blocking keyboard access to visible content)
- Focus restoration: saves `document.activeElement` on mount, restores on unmount
- Auto-focus: optional ref-based initial focus target
- ARIA dialog semantics: overlay shells get `role="dialog"` + `aria-modal="true"`, with optional `aria-labelledby`
- `useDialogClose()` context hook for children to trigger animated close

### BadgeCount

**File**: `ui/src/components/BadgeCount.tsx`

Reusable attention badge: a count in a tier-colored circle (red → orange → yellow via `lib/attentionColors.ts`; null color defaults to orange), white text. Used by NotificationBell (global badge), ProjectList, and the session list rollup badge.

### NotificationBell

**File**: `ui/src/components/NotificationBell.tsx`

Self-contained bell icon with the global attention badge and a panel dropdown. `App` has the open state; the first open is the user gesture that may request OS notification permission. A 🔊 read-aloud toggle (voice read-back) sits beside the bell, shown when the browser can play audio. Used in desktop header (App.tsx) and mobile header (`MobilePanelProjection`, via the `notificationBell` node).

-> See: [../ui/notifications.md](../ui/notifications.md) for full notification pipeline docs

### PaneSwitch
Reusable horizontal tab switcher for mobile views. Used by `MobilePanelProjection`.

### ProviderIcon
Session provider icon: SVG terminal icon for shell, a static asset for Claude, inline SVG for Codex.
