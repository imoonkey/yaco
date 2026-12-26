# Editor and Preview

Editor tabs, dirty state, draft model, markdown preview, and diff view.

## Owns

- Editor-tab behavior within a group
- Editor draft model and dirty state
- Markdown preview behavior and sync mechanism
- Diff view behavior

## Does Not Own

- Explorer interaction that opens files (see [explorer-and-changes.md](explorer-and-changes.md))
- Terminal/session behavior (see [sessions-and-terminal.md](sessions-and-terminal.md))
- Keyboard shortcuts (see [../keyboard.md](../keyboard.md))

## Related Code

`ui/src/components/Editor.tsx`, `ui/src/workspace/panels/EditorPanel.tsx`, `ui/src/workspace/PanelGroup.tsx`, `ui/src/workspace/GroupTabBar.tsx`, `ui/src/workspace/EditorActions.tsx`

## Editor Tabs in Groups

The working area is a grid of **groups**; each group's strip mixes one **editor tab** per open file/diff with terminal tabs. An `EditorPanel` is a **single-tab body**: it reads its `instanceId` (from `PanelInstanceContext`) and renders the file/diff named by that editor tab's `tabId`. The tab payload (`tabId`/`preview`/`pinned`) lives in the group's tree node, not in a per-editor view map. -> See: [../../frontend/state.md](../../frontend/state.md#workspace-hot-state--one-reducer-the-group-model).

- **Shared buffers.** File content / dirty state live in `useFileState` keyed by **path**, not by tab. The same file open as two editor tabs (in two groups) shows the same content and the same dirty dot; only the tab is duplicated, the buffer is one.
- **Line ends.** The editor works with `\n`; edits and saves keep the line end that most lines of the file have (`lib/lineEnds.ts`).
- **Tab events.** A tab click activates it via `setActiveGroupTab(groupId, instanceId)` and focuses it (`focusPane('editor', id)` on mousedown). `jumpRequest` (go-to-line) and `editorInsert` (voice) carry an `instanceId` and are consumed **iff** it matches — so the same path open in two tabs jumps only the one that was targeted. A `jumpRequest` without a line only gives the focus to the active editor: after quick open, a new file, a double-click or a tab click, not on a touch device. The next key or click cancels it, because a file can load late. Each request works one time (`lib/takeRequest.ts`).
- **A tab that comes back** has a new editor with the undo history and the cursor of the old one (`lib/editor/keptStates.ts`, the last 20 files, not over a reload).
- **Indentation.** Tab and Enter use the step that the file has already (`lib/editor/indent.ts`).
- **A change on disk** replaces only the part that differs. If it is above the first line on screen, the text stays in its place. It is not in the undo history: undo takes back only what the user typed.
- **Split.** The group tab bar has two visible split icons: **split right** and **split down**. Left-clicking one directly spawns an adjacent group in that direction, **seeded from the source group's active tab**: an editor tab is **duplicated** (a fresh instance on the same `tabId`, sharing the per-path buffer), a terminal tab is **moved** (same instance + binding, no new PTY), an empty source yields an empty group. Right-click / long-press either split icon, the tab-bar empty area, or a tab title to open the full **Split Up/Down/Left/Right** menu. The new group becomes the open target.
- **Tab context menu.** Right-click / long-press an editor tab to open a tab-aware menu. File actions render first (`Save` for dirty file tabs, `Close` or `Close Without Saving`), then a divider, then group-level Split actions and the kind-affinity toggle. The tab and menu both carry the native-context-menu suppression marker so iOS does not show its system callout.
- **Open to the side.** `Cmd+Enter` in the explorer / quick-open splits an **empty** group beside the active one and opens the focused file there (`openToSide`, non-seeding).
- **Reorder.** Tabs drag-reorder within their group (`moveTab` onto the same group); editor and terminal tabs share one freely-orderable strip.
- **Editor view controls.** The active editor tab's view toggles — the inline-suggestion sparkle and the md/html icon-only **edit | split | preview** mode toggle — render **right-aligned in the group tab bar** (`EditorActions`), not in the editor body. The middle split icon reflects the current preview split direction; when split mode is active, clicking that same icon toggles direction. On mobile (no tab bar) the controls sit in the projected editor tab row with the mic. The mode toggle writes the active tab's **per-tab** view via `setTabView(instanceId, patch)`; the suggestions sparkle writes the **global** `setAutocomplete`.
- **Close.** The `×` of the last tab of a dirty file asks before it discards the draft. If another tab shows the file, `×` closes at once and the draft stays. **Close Without Saving** discards the draft at once, for all tabs of the file. `Cmd+W` closes the tab and keeps the draft. After a close (`closeGroupTab`) the active tab falls to its neighbour. Closing the last tab in a non-last group removes the now-empty group (`closeGroup`); the final group stays alive, empty (`ensureCenterGroup`). An empty group is closable via its tab-bar **Close Group** item or `Cmd+W` when it is the active group.

The md/html view (`previewMode` / `splitDirection` / `splitSize`) is **per-tab** — carried on the editor `GroupTab` (omitted when the default `edit`/`horizontal`/`50`), so two tabs hold independent views (preview an HTML while split-editing a Markdown), and the mode travels with the tab on a move + survives reload. `editorTabView(tab)` reads it with defaults. Only **inline-suggestions** (`autocompleteEnabled`) stays global (in `WorkspaceLayout`).

## Syntax Highlighting

The editor uses CodeMirror 6 with two-tier language loading:

1. **Static** — JS/TS/JSON/Python/Markdown have dedicated `@codemirror/lang-*` imports for instant highlighting
2. **Dynamic** — All other file types (Kotlin, Go, Rust, Java, C/C++, SQL, YAML, etc.) are resolved via `LanguageDescription.matchFilename()` from `@codemirror/language-data` and async-loaded into a `Compartment`. No new packages needed — `language-data` bundles 100+ language descriptions that load on demand.

## Group Tab Bar

- Horizontal tab strip above each group's body, mixing editor and terminal tabs in document order
- Each editor tab shows filename (not full path); a terminal tab shows its session label
- Active tab has `base3` background, inactive tabs have `base2`
- Tabs can be clicked to switch and **drag-reordered** within the group
- The right edge of the bar has **split right** and **split down** icon buttons. Left-click splits directly; right-click / long-press opens the full Split Up/Down/Left/Right menu. The tab-strip empty area also opens that menu by right-click / long-press.

### Tab States

| State | Indicator | Close Behavior |
|-------|-----------|----------------|
| Clean | Close button (`×`) on right side | Close immediately |
| Dirty | Black dot on right side (replaces `×`) | `×` asks, then discards the draft |
| Preview | *Italic* tab title | Replaced by next single-click in explorer |
| Diff | File path + "diff" styling | Close immediately |
| Terminal | Session label + status dot | Close detaches the pane; the session keeps running |

### Preview Tabs

VS Code-style preview behavior. At most one preview tab exists **per group** at a time.

| Action | Result |
|--------|--------|
| Single-click in explorer | Opens **preview tab** in the target group — italic title, replaced by next single-click |
| Double-click in explorer | Opens **pinned tab** — normal title, persists |
| Double-click preview tab header | Pins it |
| Edit content in preview tab | Auto-pins it |
| `Cmd+P` file search | Opens a **preview tab** |

State is persisted to localStorage alongside other workspace state.

## Draft Model

Managed by `useFileState` (keyed by path, shared across editor tabs). Each open file path maintains:

| Field | Type | Description |
|-------|------|-------------|
| `draft` | `string \| null` | `null` = clean (shows disk content). Non-null = user has edited |
| `serverRevision` | `number \| null` | Revision for the current `serverContent`; conflict keeps this disk revision separate from the stale save token |
| `baseRevision` | `number \| null` | File mtime — optimistic-concurrency token for the save `PUT` (not the conflict signal) |
| `viewportLine` | `number` | Source line at top of editor viewport |
| `status` | `FileStatus` | `clean`, `dirty`, `saving`, `conflict`, `missing` |
| `readOnly` | `boolean` | The bytes on disk are not UTF-8 text. The editor takes no input and a line above it gives the reason |

### Draft Lifecycle

1. File opened → `draft = null`, content fetched from server, `baseRevision` recorded
2. User types → `draft` set to current content, status becomes `dirty`
3. `Cmd+S` → content + `baseRevision` sent to server. On success the draft is cleared to `clean` **only if the buffer still equals the saved bytes**; keystrokes typed during the in-flight save are kept `dirty` over the new revision (never discarded). A second save of the same file waits for the first and continues from its revision. A save that fails with 409 sets `conflict`. A save without an answer keeps the draft and says that it is not certain, unless a read already showed the saved text on disk. In `conflict`, `Cmd+S` sends nothing until the user resolves it. A save of a file that was deleted on disk creates it again and says so in a toast
4. Conflict is **content-based**: an SSE `filetree` refetch raises `conflict` only when disk content genuinely diverges from the buffer's base. The editor's own save (same content, new mtime) is absorbed silently; if disk converges to the live buffer the file returns to `clean`. A lower mtime is a change like any other; only a read that began before a save of this page is dropped, and done again
5. Conflict resolution: `forceSave()` (overwrite server) or `acceptDisk()` (discard local draft). Accepting disk applies cached disk content immediately only when the conflict state already holds a refreshed disk revision; save-time 409 states wait for the follow-up content fetch before discarding the draft. **Accept Disk Version** offers an Undo for 8 s, which puts the draft and the conflict back; it does not replace newer edits. If the file has newer edits, saved or not, or another name, a toast offers a copy of the draft.
6. Tab closed → buffer kept iff still referenced by some open editor tab **or** holds an unsaved draft (a shared-buffer GC over `editorTabPaths`); a clean, unreferenced buffer drops immediately, an unsaved one lingers (recoverable) until explicitly discarded — including a `missing` file deleted on disk while dirty
7. Switch tabs → draft preserved (survives tab switching)

### Persistence

Dirty drafts are persisted to localStorage (`yaco-drafts:<project>`, keyed by path) with debounced writes. On app reload, persisted drafts are restored and hydrated against server content to detect conflicts.

### Draft as Single Source of Truth

Both the editor and markdown preview derive from the same `draft` value (`draft ?? fetchedContent`):
- Editor: uses it as its CodeMirror document — updated **live, every keystroke**.
- Preview: renders it as markdown/HTML, but from a **debounced** copy (`useDebouncedValue`, ~180ms render-on-pause) — the preview re-parses + re-lays-out the *whole* document, so doing that mid-keystroke blocks input on a large file. It refreshes once typing pauses.
- Editor diff gutter: from a **throttled** copy (`useThrottledValue`, 120ms) of the same value.
- Save: writes the live `draft` to the server.

Both the debounce and throttle are keyed on the file path so a tab switch adopts the new file's content immediately (no stale cross-file frame). They are render-only gates — the live `draft` still drives the editor, save, conflict, and persistence paths, so those are never out of sync. -> See: [state.md](../../frontend/state.md#architecture)

## Preview Mode

The 3-icon Edit / Split / Preview toggle (or `Cmd+Shift+V` to cycle the active tab) appears in the tab bar for **previewable** files — currently `.md`, `.markdown`, `.mdx`, `.html`, `.htm`, `.csv`, `.tsv` (see `isPreviewableFile` in `ui/src/lib/binaryFiles.ts`). Mode is **per-tab**, carried on the editor `GroupTab` (`previewMode`/`splitDirection`/`splitSize`). A file that takes the place of a preview tab has the mode of that one, so the next document of a reader opens as a page too.

- **Edit**: CodeMirror editor only
- **Split**: Editor + live preview side-by-side, with a draggable divider (20%–80%). Two orientations:
  - **Horizontal** (default): editor left, preview right, vertical resize handle
  - **Vertical**: editor top, preview bottom, horizontal resize handle
  - The Split mode icon shows the active orientation; when split mode is active, clicking it toggles between horizontal and vertical
- **Preview**: Rendered preview only

On touch/mobile devices, Split mode is hidden (only Edit/Preview available).

### Deleted and binary files

A file that is gone shows "This file does not exist"; with unsaved text, the text stays with a bar above it, and a save creates the file again. A file with a NUL in its first 8000 characters shows a notice and no text, unless it has unsaved text.

### Large files (over the content cap)

`/content` caps file text at 1 MB and returns **413** above it (`FILE_SIZE_LIMIT`, see [routes.md](../../backend/routes.md)). A failed content fetch is recorded on `FileState.loadError` (set by the otherwise-swallowing `.catch`es in `useFileState`), which drops `activeFileLoading` so the pane shows a **`FileTooLarge`** notice instead of an infinite spinner. The error blanks a stale clean buffer only on a 413 — a transient (non-413) refetch failure never wipes an open file, and an unsaved draft is always kept.

HTML over the cap **still previews**: `HtmlPreview` fetches `/raw` (20 MB) as **text** into the same srcdoc (`useRaw = tooLarge && no buffer`). Other oversize files (e.g. large JSON) show only the notice.

### Markdown rendering

- Uses `marked` library for markdown → HTML, with the rules of `lib/cjk.ts` for bold text and addresses beside CJK punctuation
- Renders inside a `.markdown-preview` styled container
- Renders the draft content (not refetched from disk)
- Syntax highlighting on code blocks via `@lezer/highlight` (classHighlighter + language parsers). Code blocks use horizontal-only overflow with `overscroll-behavior-x: contain` so vertical wheel events propagate to parent.
- Tables are wrapped in a `.table-scroll` div via custom `renderer.table` in `markdown.ts`, enabling horizontal scroll for wide tables.
- **`/discuss` Q&A tinting**: a custom `renderer.blockquote` in `markdown.ts` tags blockquotes whose leading marker is `**Q{n}**` or `**A{n}**` (the `/discuss` skill convention) with `discuss-q` / `discuss-a` classes, plus `discuss-new` when the marker carries `<mark>` (the newest round). `.markdown-preview` washes questions blue and replies cyan, and renders the newest round as a page-background cutout with a contrasting magenta rim, so multi-round in-doc Q&A is scannable from the preview. Plain blockquotes match nothing and keep the default style; the markdown source stays plain `>` / `>>`.
- **YAML frontmatter**: a leading `---` fence (GitHub-style, closed by `---` or `...`) is rendered as a bordered key/value metadata table (`.markdown-frontmatter`) instead of being mis-parsed by `marked` as a setext heading. `extractFrontmatter()` in `markdown.ts` detects the block and reports its line span; a minimal indentation-based `parseYaml` (no extra dependency) handles scalar maps, nested maps (rendered as sub-tables), block lists, and inline `[a, b]` flow lists, degrading unknown shapes to plain text. The frontmatter renders as its own `.markdown-block` and the body is lexed with the line counter offset past the fence so scroll-sync anchors stay aligned.
- **innerHTML management**: does NOT use `dangerouslySetInnerHTML` (React 19 re-applies it on every render). Instead, manages innerHTML manually via `useLayoutEffect` + `appliedDomKeyRef`. Only sets innerHTML when the HTML string actually changes. Saves and restores `<pre>` horizontal scroll positions across DOM recreation.
- **Mermaid diagrams**: ` ```mermaid ` code fences render as SVG diagrams inline via the `mermaid` library. Mermaid is loaded lazily on first use via `loadMermaid()` from `workspace/markdown.ts` (dynamic `import('mermaid')` ) so the ~500KB core stays out of the main bundle. The colors come from the `--sol-*` tokens (`workspace/mermaidTheme.ts`), and a change of the theme draws the diagrams again. Rendering uses `mermaid.render(id, source)` per diagram in a `useEffect`, reading `textContent` (not `innerHTML`) to avoid HTML entity issues. Parse errors display inline as red text — but note `mermaid.render()` also leaks its own error diagram as a direct `document.body` child (`#dmermaid-…`) and throws without removing it, so the loop must sweep `body > [id^="dmermaid-"]` each pass and drop `#d<id>` on failure; otherwise a transient broken edit leaves a "Syntax error" bomb floating over the preview that survives every later valid render (until reload). When mermaid diagrams are present, `setHtml` is deferred until all diagrams are rendered in a detached DOM — prevents flash of raw mermaid source on each keystroke.

### HTML rendering

`HtmlPreview` (`ui/src/workspace/HtmlPreview.tsx`) renders `.html`/`.htm` files inside an `<iframe>` with `sandbox="allow-scripts allow-modals allow-popups allow-forms"` (**no** `allow-same-origin`, `allow-top-navigation`, or popup sandbox-escape) and `referrerpolicy="no-referrer"`. The frame gets an opaque origin so its scripts cannot reach the parent app, localStorage, cookies, or our APIs — the load-bearing boundary for previewing untrusted (often agent-generated) HTML; the other flags only grant in-page interactivity. The preview injects `<base href="about:srcdoc">` when the document does not already define a base tag, so fragment links like `#section` scroll inside the iframe instead of navigating to the Workflow app shell. Self-contained HTML (inline CSS/JS, data URIs, CDN-hosted assets) renders normally; relative asset URLs (`<img src="./logo.png">`) remain unsupported because they are pinned to `about:srcdoc` instead of a project file URL — to support those, a future change would need a path-segment file-serving endpoint plus a project-aware `<base href>`. For large files the preview reads `/raw` **as text** and feeds it through the *same* srcdoc (never `<iframe src={rawUrl}>`); this — together with `.html` being deliberately absent from the raw MIME map (served `application/octet-stream`, see [routes.md](../../backend/routes.md)) — keeps the opaque-origin boundary intact and avoids a `GET /raw?path=…html` rendering attacker HTML on the app origin. There is no scroll sync for HTML (the cross-origin sandbox boundary blocks the source-line anchor trick used for markdown), so split mode shows two independently scrolling panes.

### CSV/TSV rendering

`DelimitedPreview` (`ui/src/workspace/DelimitedPreview.tsx`) renders `.csv`/`.tsv` as a spreadsheet-style table. Parsing is `papaparse` (`delimitedTable.ts`), which handles quoted fields containing the delimiter or a newline, CRLF, and BOM; `.tsv` is pinned to tab while `.csv` uses Papa's delimiter sniffing, so semicolon-separated exports read correctly. Papa's per-row `errors` are recovered warnings and are not surfaced — whatever parsed is previewed, and a file yielding no columns shows a "No rows to preview" placeholder.

The first row is the header; rows are squared to the widest row so a ragged file never shifts cells into the wrong column. Column widths come from the longest value in the first 200 rows, clamped to 6–48 `ch`. The base font size (`--text-ui-xl`, matching the markdown preview) sits on the outer wrapper so those `ch` widths resolve against the same font the cells render in. Rows are banded by display position, mixing `--sol-muted` into the editor background rather than washing the translucent `--sol-subtle-bg` over it, so both row colours are opaque.

**Scroll cost** is the design constraint, since React Compiler skips this component (both TanStack hooks return functions it cannot memoize safely). The rendered window moves in blocks of 8 rows, so most scroll frames render nothing. Rows render through a `memo`'d `DelimitedRow` taking only primitives, so a scroll reconciles only the rows that enter the window. The row-number gutter is deliberately **not** frozen: `position: sticky` on every rendered row doubles the dropped frames. A frozen gutter needs one sticky overlay column outside the row markup.

**Text selection**: `DesktopPanelTreeLayout` puts `select-none` on the whole panel tree so its hand-rolled pane drags don't paint a selection, and that inherits into every panel. A reading surface has to opt back in or its text cannot be selected or copied at all — this preview sets `user-select: text` on its root the way `TerminalPanel` does, and `.markdown-preview` carries the same opt-in in `index.css` for the same reason. It reverts to `none` mid column-drag so resizing doesn't smear a selection across cells.

**Overflow** is clip-or-wrap, toggled from the status bar and defaulting to clip. Clipped cells cut off with an ellipsis and carry the full value as a `title` tooltip; wrapped cells drop the tooltip (the text is already on screen) and use `pre-wrap` + `overflow-wrap: anywhere`. Wrapping makes row heights unknowable ahead of layout, so in that mode each rendered row takes `virtualizer.measureElement` as its ref and the fixed `height` comes off; toggling calls `virtualizer.measure()` to void the cached sizes, and the ResizeObserver behind `measureElement` corrects the rest as rows render.

**Column widths** are drag-adjustable from a 6px grip on each header's right edge (pointer events, so it works for touch; double-click hands the column back to auto). Overrides live in a `col → px` map and the grid template mixes units — `120px` for a dragged column, `24ch` for an untouched one — which is why this does not use react-table's `columnSizing`: that API is px-only and would need the `ch` auto-widths converted to px for seed values. Overrides reset when the file changes.

Both the wrap mode and the column widths are view state local to the component; they are not carried on the tab like `previewMode` is, so they reset when the tab is closed.

**Sorting** comes from `@tanstack/react-table` — headless, so it contributes the row model only and the markup/styling stay ours. Clicking a header button cycles asc → desc → unsorted; shift-click adds a sort level. Every column uses the `alphanumeric` sorting function: CSV values are all strings, and it compares embedded numbers numerically so `"99"` sorts below `"100"`. Sorting spans the whole file, not the rendered window (the sorted row model feeds the virtualizer), and resets the scroll offset so a new order doesn't strand the reader mid-file. The row-number gutter shows `row.index + 1` — the row's position in the **file**, not the display position, so a sorted view still points back at the source line. `aria-sort` is mirrored on each `columnheader`.

Rows are windowed with `@tanstack/react-virtual`, so a file at the 1 MB cap costs the same to scroll as a small one. Virtualization needs absolutely-positioned rows, which native table layout cannot express, so the table elements carry `display: grid` — that drops implicit table semantics, hence the explicit `role="table"/"row"/"columnheader"/"rowheader"/"cell"` on every element. The header row is `position: sticky`; the row-number gutter scrolls with the data.

There is no scroll sync for CSV (no source-line anchors); split mode shows two independently scrolling panes.

### Source-Line Anchored Sync (markdown only)

Preview and editor share a viewport position via source-line anchors (not scroll percentage).

| Direction | Behavior |
|-----------|----------|
| Editor → Preview | Editor tracks viewport top line. In split mode, preview scrolls in real-time to the corresponding block. When switching from edit to preview mode, scrolls to the heading or block nearest that line. |
| Preview → Editor | In split mode, scrolling preview updates the editor viewport in real-time. **Double-clicking** in preview jumps to that source line (stays in split mode). In preview-only mode, double-clicking switches to edit mode and jumps to the source line. Single clicks are reserved for link navigation to avoid accidentally jumping into edit mode. |

This is more stable than scroll-percentage sync because editor and preview have different line heights and layouts.

#### Sync Architecture

**Imperative sync channel** — split-mode scroll sync bypasses React state entirely. `WorkspaceEditorArea` maintains a `syncRef` with `scrollEditor`/`scrollPreview` functions. Each component registers a LERP-based scroll function via `onRegisterSync` on mount; the other side's scroll handler calls it directly.

**LERP interpolation** — passive side goes 20 % of the way in each frame (`lib/easeScroll.ts`) instead of instant `scrollTop = target`. A step is at least 1 px, because Safari cuts `scrollTop` to a full pixel, and the loop also ends at the end of the content. This eliminates micro-jitter during momentum deceleration. `wheel`/`touchstart` events cancel the LERP when the user directly scrolls the passive pane.

**Position cache** — `buildAnchorCache()` caches `{lineStart, lineEnd, top, bottom}` for each `.markdown-block` element. Rebuilt on `html` change (`useLayoutEffect`) and container resize (`ResizeObserver`). Zero DOM queries or layout reads during scroll. Requires `position: relative` on `.markdown-preview` so `offsetTop` is container-relative.

**Local viewport line state** — `localViewportLine` in `WorkspaceEditorArea` avoids re-rendering the full Workspace tree on every scroll frame. Persisted to parent (`useFileState`) via 150ms debounce. `latestLineRef` tracks the true current position; flushed to state on tab or mode change so newly mounted components get the correct position.

**Mobile** — preview uses a native passive `scroll` listener. Touch devices debounce viewport reporting to scroll-end (120ms) for native momentum; desktop reports synchronously.

**Feedback-loop guards:**
- `applyingViewportRef` — suppresses `onScroll` report after programmatic scroll from initial positioning
- `lastReportedLineRef` — suppresses programmatic scroll when `viewportLine` prop echoes back our own report
- `syncActiveRef` — suppresses scroll reporting while LERP is running on the passive side
- `anchorScrollRef` — suppresses scroll reporting + incoming LERP during anchor link navigation (prevents the sync loop from cancelling `scrollIntoView`)

### Preview Double-Click-to-Edit

Double-clicking inside the preview:
1. Identifies the clicked block's approximate source line
2. In split mode: jumps the editor to the corresponding source line (stays in split)
3. In preview-only mode: switches to edit mode and moves the cursor to the source line

Single clicks are intentionally inert for line-sync — they're reserved for link navigation (next section), so a stray click doesn't flip into edit mode.

### Preview HTML

HTML in a Markdown file is sanitized ([security.md](../../security.md#html-in-the-page)). `<details>`, `<mark>`, tables and image sizes stay. Inline `style`, `<style>`, forms, frames and links such as `file:` or `vscode:` are removed.

### Preview Link Navigation

Clicking links in the preview intercepts navigation to keep the SPA intact:

| Link type | Behavior |
|-----------|----------|
| Relative file path (`./foo.md`, `../bar.ts`) | Resolved against current file's directory via `resolveRelativePath()`, opened as editor tab via `onNavigateToFile` |
| Folder path (trailing `/`, e.g., `backend/`) | Resolved against current file's directory, expands the target folder in the file explorer sidebar via `onNavigateDir` |
| Link with a scheme (`https:`, `mailto:`) or `//`, also in a diagram or a formula | Opens in a new browser tab |
| Anchor-only (`#heading`) | Scrolls the preview to the matching heading via `scrollIntoView` on the element with the corresponding `id` |

**Folder links** — hrefs ending with `/` are detected as directory references. Instead of opening a non-existent file, the click handler delegates to `onNavigateDir`, which expands the folder in the sidebar explorer.

**Anchor links** — each heading has the id that GitHub gives it (`## A & B` → `id="a--b"`; a second `## Findings` → `findings-1`), made by `slugOf` in `markdown.ts`. CJK letters stay.

`resolveRelativePath(currentFilePath, href)` handles `./`, `../`, bare relative segments and percent-encoding. The `MarkdownPreview` component receives `filePath`, `onNavigateToFile`, and `onNavigateDir` props; click interception is handled via a delegated `onClick` on the preview container that walks up to the nearest `<a>` element.

**Image src rewriting** — relative `<img src>` URLs are rewritten in each new block before it is in the page (`showBlocks`). Each `<img[src]>` whose value lacks a scheme (`http:`, `https:`, `data:`, `blob:`, `//…`) is resolved against `filePath` via `resolveRelativePath` and pointed at the server's `rawFileUrl(projectName, resolvedPath, worktree)` endpoint (`/api/files/<project>/raw?path=…&worktree=…`). This mirrors the `<a>` handling so READMEs with `<img src="doc/screenshots/foo.png" />` render correctly in preview. `MarkdownPreview` therefore takes `projectName` and `worktree` props in addition to `filePath`. Markdown image syntax is rewritten by the same pass since `marked` emits a plain `<img src>`.

-> See: `ui/src/workspace/markdown.ts` (`fileLink`, `resolveRelativePath`, `slugOf`), `ui/src/workspace/MarkdownPreview.tsx` (click handler + props), `ui/src/workspace/panels/EditorPanel.tsx` (wiring)

## Editor Features

- **Syntax highlighting**: TypeScript, TSX, JavaScript, JSX, JSON, Python, Markdown (fallback for other types)
- **Search**: CodeMirror built-in search (`Cmd+F`)
- **Scroll past end**: enabled, so last line can scroll to top of viewport
- **Line numbers**: shown in gutter
- **Active line**: highlighted (both line and gutter)
- **Bracket matching**: highlights matching brackets
- **Auto-close brackets**: automatically closes `()`, `[]`, `{}`, quotes (`closeBrackets` + `closeBracketsKeymap` from `@codemirror/autocomplete`)
- **Indent on input**: auto-indents after language-aware triggers (`indentOnInput`)
- **Code folding**: fold gutter with clickable markers + keyboard shortcuts (`foldGutter` + `foldKeymap`)
- **Read-only mode**: for a file that is not UTF-8 text

## Inline Suggestions

Markdown-only ghost-text suggestions of at most two lines that continue the sentence, list item, or table row the user is writing. **Off by default** — the user opts in per project.

-> See: `ui/src/lib/editor/inlineAutocomplete.ts`, `ui/src/components/Editor.tsx`, `ui/src/workspace/WorkspaceEditorColumn.tsx`

### Eligibility

The extension only mounts, and only requests a suggestion, when **all** guards pass:

- File is `.md`, `.markdown` or `.mdx`.
- Editor is editable (not read-only, not a diff tab).
- Cursor is **not inside a fenced code block** (` ``` ` / `~~~`).
- Cursor is **not mid-word** (skipped when word chars sit on both sides).
- Selection is empty and the transaction is genuine user typing (not paste, programmatic sync, accept, save, or jump).
- File path does not match the secret-glob exclusion (`.env*`, `*.pem`, `*.key`, `*.crt`, `id_rsa`, `.ssh/**`, `secrets/**`). The server also excludes `id_rsa*`.

Typing is debounced by `SUGGESTION_DEBOUNCE_MS` (1000ms). Any cursor move, edit, blur, paste, mode toggle, or disable cancels pending/in-flight work and clears the ghost.

### Keyboard Actions

When a ghost suggestion is visible:

| Key | Action |
|-----|--------|
| `Tab` | Accept the full suggestion |
| `Esc` | Dismiss |
| `Alt-Tab` | Manual trigger — request a suggestion at the cursor immediately (still respects file-scope, fenced-code, secret, and availability guards) |

Continuing to type clears the current ghost.

### Toggle

The tab-bar AI toggle **"inline suggestions"** defaults to off, and persists per project. Its tooltip states plainly that enabling it sends nearby markdown text to the model provider. A server env switch (missing `GROQ_API_KEY`) reports the feature unavailable.

### Privacy

- **Content leaves the machine only when enabled.** Default-off means nothing is sent until the user opts in; when on, nearby markdown text + heading path go to the configured model provider.
- **Secret-glob exclusion** applies even to markdown files — checked client-side before the request and defensively server-side.
- **Content-free local metrics** only: per `(project, worktree)` counters in `localStorage` with no document, prompt, suggestion text, or absolute paths. See [the README evaluation gate](../../README.md#inline-suggestions--evaluation-gate).

## Git Diff Gutter Indicators

VS Code-style gutter markers in the CodeMirror editor showing line-level change status against HEAD.

-> See: `ui/src/lib/diffGutter.ts`, `ui/src/lib/parseDiff.ts`, `ui/src/lib/wordDiff.ts`

### Markers

| Change type | Gutter marker | Line tint |
|-------------|---------------|-----------|
| Added | 3px green bar | Faint green background |
| Modified | 3px blue bar | Faint blue background |
| Deleted | Red triangle at anchor line | None (no current line to tint) |

Markers reflect the **live editor buffer** diffed against the HEAD baseline, so unsaved edits update the gutter immediately (no save required).

### Inline Hunk Popup

Clicking a gutter marker opens a block widget below the anchor line showing the hunk diff:
- Change badge (Added/Changed/Deleted) with accent color
- Header row with hunk context and prev/next navigation buttons
- Body rows with line numbers and word-level highlights for modified rows
- Left border accent matches hunk type color
- Large hunks (>20 rows) truncate with "Show more" button
- Deleted-only hunks show "N lines deleted nearby" context in header
- One popup open at a time; dismissed by Escape, clicking outside, close button, or switching files

### Data Flow

```
active file → fetchGitBaseline (GET /api/git/:project/baseline → HEAD blob)
  → buildEditorBufferDiff(baseline, live buffer) → ParsedFileDiff → .hunks → Editor prop → setDiffData StateEffect
```

The baseline is the file's HEAD content; the gutter is `buildEditorBufferDiff` of that against the current buffer, so saved and unsaved edits share one coordinate system. For **symlinks**, the baseline endpoint resolves the link and reads the *target's* HEAD blob — `git show HEAD:<symlink>` would return the link text and paint the whole file as changed. Untracked files (and symlink targets outside any repo) get an empty baseline, so the whole file shows as added.

The extension is always installed; empty hunks is the no-op case.

### Known Limitations (v1)

- No stage/revert controls in popup
- No syntax highlighting inside popup

## Diff Tab

Rich diff rendering for git-changed files. Uses `DiffTab` component (`ui/src/workspace/diff/DiffTab.tsx`) consuming the shared `ParsedFileDiff` model.

-> See: `ui/src/workspace/diff/DiffTab.tsx`, `ui/src/workspace/useWorkspaceDiff.ts`, `ui/src/lib/diffHighlight.ts`

- **Unified view**: dual old/new line numbers, word-level highlights for modified rows
- **Split view**: side-by-side 5-column grid (desktop only, hidden on mobile)
- **Syntax highlighting**: per-line tokenization reusing the editor's Lezer parsers + `editorHighlight` style (`lib/diffHighlight.ts`); syntax drives foreground, add/del drive background tint, word-diff backgrounds layer on top via `mergeSyntaxAndWord`. Per-line (GitHub-style) since a diff only carries hunk fragments — multi-line constructs may be approximate. Falls back to plain text for unsupported languages or before the async parser loads.
- **View mode**: persisted to `localStorage["yaco-diff-viewmode"]`
- **Navigation**: `j`/`k` or ↑/↓ for the changes of the file, `[`/`]` or ‹/› for the files of the list that the diff is in (Changes or a comparison), and a click on `2 / 6` shows that list
- **Number of a line** of the new file: a click is for a [comment](explorer-and-changes.md#comments-on-lines) to an agent. With no agent to get it, the click copies `path:line`, and a Shift click `path:from-to`
- **Open file**: opens the file at the active change
- **Selection**: a drag selects the code only, without line numbers and headers. Of a changed line it takes the old and the new text
- **Context collapse**: long in-hunk context runs collapse with expand-on-click; inter-hunk gaps show non-expandable "N unchanged lines omitted"
- **Single line number column**: a new file shows only new line numbers, a deleted one only old ones
- **No text to compare**: an image shows as it is now, the old one does not show. Another binary file, an empty file and a rename without a change have a line that says so. The toolbar stays, so the way to the next file does too
- **State**: `useWorkspaceDiff` stores the raw and parsed diff of the active path, re-fetches at each SSE git event, because a second edit of the same lines leaves the git status equal. The active change stays active

## Reading and answering

- **Place.** `previewBlocks.ts#showBlocks` keeps the element of each block that did not change: those whose text is there equally often before and after. Of several equal blocks the neighbors must be the same too; otherwise it is not certain which one it is, and it is made again. `keepingPlace` then holds the first block on screen that is still there. At the very top nothing is held, so new text shows. A diagram is drawn again only when its source or the theme changes.
- **Links.** `markdown.ts#fileLink` reads `file.ts:60`, `file.ts#L60` and `file.md#heading`. `followLink` opens a Markdown file as a page if its tab is new; an open tab keeps its view. `anchor` becomes a line in `WorkspaceEditorColumn`, and the editor or the preview takes the jump.
- **Files in backticks.** `src/cart.ts:40` is a control with the rules of a chat (`filePaths.ts#fileRef`, `useFileRefs`): inside the project, first from the folder of the document, then from its parents, then the search index. A click asks if the file exists.
- **Which group.** `useLayoutState.ts#linkGroup`: a link in a session opens in another group that shows a document, else in one that has one behind another tab. The last used one wins; the side has no meaning. Without such a group the usual rule applies.
- **Contents.** `ContentsMenu` reads the headings when it opens, and works in each view.
- **Comment.** The pointer, or a tap, on a block shows the button in its margin. `PreviewComment` marks the block and stays with it while the agent writes. "Save comment" (Enter on a desktop) puts a `>` quote under the block (`withComment`) and saves; with unsaved text in the file it only adds the quote. It refuses in a code block without an end, and when its block changed. "To <session>" puts `path:line`, the quote and the remark into the input of an agent, Chat or terminal, and sends nothing. In Chat it goes to the end of the draft, but above an answer that is only begun (`My answer:`, `addToDraft.ts`): the last used session if it is on screen, else one that is. Not for a shell, which can run each line of a paste. "Copy" takes `path:line` with the Markdown source. A selection in the block takes the place of the block in both.
- **Narrow pane.** The width of the pane counts, not that of the window (container `preview`): below 640 px a table gets columns up to 180 px and scrolls. A diagram is never below 65 % of its size.
