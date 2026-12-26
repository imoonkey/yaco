# Explorer and Changes

File tree, CRUD operations, git badges, context menu, drag-and-drop, and file reveal.

## Owns

- Explorer tree behavior and rendering
- Context menu actions
- Git status display in tree and Changes panel
- File reveal and selection sync

## Does Not Own

- Editor behavior when files are opened (see [editor-and-preview.md](editor-and-preview.md))
- Diff view rendering (see [editor-and-preview.md](editor-and-preview.md))
- File tree data fetching (see [../../frontend/hooks.md](../../frontend/hooks.md))

## Related Code

`ui/src/components/FileExplorer.tsx`, `ui/src/components/fileExplorerNode.tsx`, `ui/src/workspace/useWorkspaceNavigation.ts`

## Explorer Tree

Virtualized file tree using react-arborist with react-window.

### Rendering

- Custom node renderer with VS Code Seti icon theme SVGs (135 file-type icons, `ui/src/lib/setiIcons.ts`: the 25 common ones are in the bundle, `seti-icons-more.json` is read when a file first needs another one, and shows the default icon until then). Multi-extension matching (`.spec.ts`, `Dockerfile`, `.gitignore`, etc.) with per-filename caching. Icons shared between file explorer and tab bar.
- Directory nodes: folder icon (open/closed states)
- Indentation shows hierarchy depth
- Selected node has highlight background

### Git Status Indicators

- Files: M/A/D/U badge after filename
- Folders: yellow dot indicator if any descendant has changes

### Navigation

- Single-click file → opens in **preview tab** (italic title, replaced by next single-click)
- Double-click file → opens as **pinned tab** (normal title, persists)
- Click directory → expands/collapses
- `Cmd/Ctrl+Click` → toggle node in selection (multi-select; does **not** open preview)
- `Shift+Click` → range-select between anchor and clicked node
- Arrow keys → navigate up/down
- Keys → see [../keyboard.md](../keyboard.md#file-explorer-shortcuts)
- A folder loads its files each time that it opens, by click or key (`onToggle`)
- A change of the active tab selects its row but leaves the focus where it is

Modifier handling lives in `fileExplorerNode.tsx#handleClick`, which intercepts the click instead of delegating to `node.handleClick`: a modifier click must select only, never fall through to the preview-open / directory-toggle side-effects below it. react-arborist's own `NodeApi.handleClick` handles `metaKey || ctrlKey` and `shiftKey` correctly, so that side-effect skip is the only thing the override is for.

### Selection Sync (File Reveal)

When a real file tab is active in the editor:
1. Explorer selects the matching tree node
2. Parent folders are auto-expanded

This keeps the current editing context visible in the explorer at all times.

## Context Menu

Right-click on any tree node shows:

| Action | Behavior |
|--------|----------|
| Open beside | A file only, not on a phone: opens it in a new group at the right of the last used one, which stays as it is |
| New File | Creates empty file in the node's directory (or parent if node is a file) |
| New Folder | Creates directory in the node's directory |
| Rename | Enters inline rename mode on the node |
| Delete | Moves the file or folder to the trash, and a toast offers Undo for 8 s. If the right-clicked node is part of a multi-selection, takes **all** selected nodes, without what is in another selected folder -> See: [Delete](#delete) |
| Copy Relative Path | Copies project-relative path to clipboard |
| Copy Absolute Path | Copies full filesystem path to clipboard (worktree-aware) |
| Reveal in Finder | Opens the containing folder in OS file manager (macOS: Finder, Linux: xdg-open) |

## Header Actions

Explorer header actions are icon buttons, with refresh fixed at the far right so
manual sync controls land consistently across workspace sections:

| Button | Behavior |
|--------|----------|
| Collapse All | Collapses all visible directories and clears the loaded-directory cache |
| New File | Creates file in last-focused directory (or root if none focused) |
| New Folder | Creates directory in last-focused directory |
| Refresh Explorer | Re-fetches the root tree and every currently expanded directory via `useFileTree.refresh()`; the icon spins until the fetch cycle finishes |

## CRUD Operations

| Operation | Trigger | API Call |
|-----------|---------|----------|
| Create file | Header button, context menu | `POST /api/files/:project/create-file` |
| Create directory | Header button, context menu | `POST /api/files/:project/create-dir` |
| Rename | Context menu | `POST /api/files/:project/rename` |
| Move | Drag and drop | `POST /api/files/:project/move` |
| Delete | Context menu, `Delete`, `Cmd+Backspace` | `POST /api/files/:project/delete`, Undo: `/restore` |
| Reveal | Context menu | `POST /api/files/:project/reveal` |

All mutations are **optimistic**: the tree is patched locally before the server call completes. On failure, the tree is refreshed from the server.

**Tab retargeting (rename/move):** When a file or directory is renamed or moved, every editor tab's `tabId` across all groups (`retargetPaths` → `RETARGET_PATHS`), the file state entries (in `useFileState`), and `selectedFilePath` are updated to reflect the new path. Diff tabs (`diff:<path>`) are retargeted on their underlying path, preserving `base`/`compare` refs. Directory renames retarget all descendant paths. If the user switched the worktree before the server answered a rename, a move or a delete, only the file state of the worktree of that request changes; the tabs and the selection stay. A new file then does not open.

### Delete

- **No question.** A folder goes without one too: Undo is one click, and after it the file manager still has the folder. The dialog comes only when the server answers `noTrash`; then the delete is for ever, and the dialog says so.
- **Tabs** below the path close when the server confirms, and their file state entries go. A tab with unsaved text stays: it says that the file is gone, a save creates it again, and after Undo it is an ordinary unsaved tab.
- **Undo has its own place:** bottom left on a desktop, the bottom on a phone. The notices of agents come at another place, so none of them covers it or moves it. The Undo of discarded edits is there too. An offer to copy a text stays with the notices: it is there for 30 s, and at the place of Undo it would cover the start of the input.
- **Undo never writes over a new file.** The deleted one then stays in the trash. Undo does not open closed tabs again.
- On a phone the notice is at the bottom: at the top, where the other notices are, it would cover the buttons of the session list.
- YACO never empties the trash, so a delete frees no disk space. Do that in the file manager.

All operations also trigger file tree refresh via SSE `filetree` channel. **Important:** parent directories must be registered via `useFileTree.expandDir()` (not just react-arborist's internal `open()`) for SSE refresh to re-fetch their children. `onToggle` of the tree and `handleExpandFolder` both call `expandDir` for this reason.

## Inline Rename

1. Right-click file → context menu → Rename
2. react-arborist shows an input field over the node name
3. For files, only the stem (name without extension) is pre-selected; for directories, the full name is selected
4. Enter confirms, Escape cancels
5. No-ops are rejected (new name same as old name, empty, contains `..` or `/`)
6. On confirm: tree is optimistically updated, `POST /api/files/:project/rename` called, tabs retargeted

## Drag and Drop

- Drag a file or folder onto a directory node to move it, or beside a node of the root to move it to the root
- Multi-selected nodes drag together — `onMove` iterates `dragIds` and issues one `POST /api/files/:project/move` per source; per-item failures roll back only that item
- Uses react-arborist's built-in DnD support

## Explorer Path Copy

When the Explorer owns focus, `Cmd+C` copies the selected file's project-relative path instead of browser page text.

## Changes Panel

Displays git-changed files from `useGitStatus()`.

### Behavior

- Each row shows: file path, status badge (M/A/D/U)
- Click a file → opens Diff as a **preview tab** (italic title, replaced by next change click); Explorer selection is left unchanged
- Double-click a file → opens Diff as a **pinned tab** (normal title, persists)
- All of the row is one target. **Open file** in the diff opens the file at the change; a click on a folder of its breadcrumbs shows it in the explorer
- A file that was renamed with git (staged or committed) has its old path in the tooltip and above its diff
- The files of a new folder are rows of their own. Above 500 new files a new folder is one row, and a click expands it in the explorer
- Preview tab behavior: diff tabs opened from Changes follow the same preview semantics as single-click files in explorer — they are replaced when clicking a different change, unless the user pins them (double-click the change row or tab title)

### What an agent changed

**Show changes** in the menu of a session row, or a click on the folder below the composer in Chat, selects the
checkout of the session and opens the comparison `main` (`master` in a repository without `main`) → `Working Tree`: all commits of the branch, and what is not
committed or not in git yet. For a session in the primary checkout it opens the plain list. On a phone, back returns
to the chat. When the list of worktrees does not have the folder, the page asks for the list once and opens the changes after it. On a desktop the click gives Changes about half of its column until the comparison ends, or until another
project or worktree is open. The stored layout does not change, and a size that the user dragged stays. (`showChangesOf` in `WorkspaceProvider.tsx`)

A comparison starts at the commit where the two sides parted, so what `main` got later is not in it. The list
loads again at each git signal, because a merge can leave the git status equal.

The commits of the head that the base does not have are listed above the files, newest first, at most 100 and without
merges. A click on one shows only what that commit changed, also in the diff and for `‹` `›`; a second click, or
**Show all**, goes back. One commit alone starts folded. A chosen commit that the branch loses (an amend, a rebase)
gives way to the whole comparison. (`CommitList.tsx`, `shownOf` in `compareState.ts`)

### Comments on lines

A click on a line number of a diff against the working tree opens a box below the diff. A click on another number
makes a range; a second click on the same number, or **Copy**, copies `path:line`. **Add** (Enter on a desktop) puts
the reference, the text of at most 5 lines and the comment at the end of the chat draft of the session under **For**:
the one that the user came from with **Show changes**, else the only one of the checkout, else the one that the user
chooses. The start of an answer to a question (`My answer:`) stays last in the draft. Nothing is sent: **Open chat**
goes to the draft. When the file changes under an open box, the marks go away and the next click starts again; the
comment keeps the lines that it was written for. While agents show as terminals, the button is **Open terminal** and moves the draft into the input
box of the agent; when that has other text, the draft stays in Chat and a notice says so. Images stay in Chat. With no such session, and
for a commit or two commits, a click copies at once. (`LineComment.tsx`)

### Refresh

Git status refreshes via SSE `git` channel with 30s fallback polling. The
Changes header also exposes a far-right refresh action for user-initiated
resync; in normal mode it calls `useGitStatus().refresh()`, and in Compare mode
it re-fetches the active compare refs. The refresh icon spins until the request
settles.

## File Search (Cmd+P)

Quick-open modal for navigating to any file.

### Data Source

Fetches `GET /api/files/:project/search-index` on each open. Uses `git ls-files --cached --others --exclude-standard` (fast, reads git index). Falls back to recursive walk for non-git projects (100k file budget).

### Behavior

- Search bar with fuzzy match on file path and name
- Results are files only. With no query, the list has the recent files
- File selected → opens as **preview tab** (temporary), explorer reveals the file (expands all ancestor dirs)
- `.gitignore` toggle: includes gitignored files (except hardcoded IGNORE dirs like `node_modules`, `.git`, `build`)
- Keyboard: Arrow Up/Down, Enter to select, Escape to close

## File Tree Caching

The file tree has no cache. A project or worktree switch shows a skeleton until the root is read.
