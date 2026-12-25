# Keyboard Shortcuts

Complete keyboard shortcut reference.

## Owns

- All keyboard shortcut bindings and their behavior
- Shortcut conflict resolution rules

## Does Not Own

- Detailed behavior of the features shortcuts invoke (see respective spec pages)

## Related Code

`ui/src/App.tsx`, `ui/src/workspace/useWorkspaceKeyboard.ts`, `ui/src/lib/keys.ts`, `ui/src/workspace/ShortcutSheet.tsx`, `ui/src/components/Editor.tsx`, `ui/src/components/Terminal.tsx`, `ui/src/components/NextUp.tsx`

The page reads its key names from one list, `KEYS` in `lib/keys.ts`: the shortcut sheet, the hints and the tooltip of a button that has a key (`withKeys`). The key name is not in the accessible name.

## Global Shortcuts

| Shortcut | Context | Action |
|----------|---------|--------|
| `Cmd+1` … `Cmd+9` | Any view | Switch to visible project tab N. Holding `Cmd` reveals numeric index hints next to the first 9 project names in the sidebar. |

## Workspace Shortcuts

| Shortcut | Context | Action |
|----------|---------|--------|
| `Cmd+B` | Workspace | Toggle the left dock (Projects + Explorer + Changes) |
| `Cmd+Shift+B` | Workspace | Toggle right session/terminal pane |
| `Cmd+Ctrl+1` … `Cmd+Ctrl+9` | Workspace | Switch to session N (in display order). Holding `Cmd+Ctrl` reveals numeric index hints next to the first 9 session names in the sidebar. |
| `Cmd+Ctrl+0` | Any view | Open the next session that needs you: the one that the strip in the top bar names. No effect when none waits, or while a dialog is open |
| `Cmd+Ctrl+↑` / `Cmd+Ctrl+↓` | Workspace | Cycle to the previous/next session (focus-or-create its terminal tab; never rebinds the active terminal). A session that you only pass stays a preview, so one tab is enough. Wraps around. |
| `Cmd+Ctrl+←` / `Cmd+Ctrl+→` | Workspace | Cycle the **active group's** editor tabs left/right (wraps around) |
| `Cmd+\` | Workspace (editor/terminal/tasks focused) | Split the **active group** (the focused tab's group) along its geometry-default axis (wide → right, tall → below) — the new group is **seeded** from the active tab (an editor tab is duplicated, a terminal tab is moved; a tasks split yields an empty group — the singleton is never cloned) |
| `Cmd+K Cmd+\` | Workspace (editor/terminal/tasks focused) | Split the active group along the **orthogonal** axis |
| `Cmd+K Cmd+←` / `Cmd+K Cmd+→` | Workspace | Go to the previous / next group of the working area and to its active tab. Wraps around. No effect while a dialog is open |
| `Cmd+Enter` | Workspace (explorer file focused, not in a text field) | Split an empty group beside the active one and open the focused file there (`openToSide`) |
| `Cmd+Shift+T` | Workspace | Toggle the Tasks tab — absent → open + focus the task graph; focused → close; present but unfocused → focus it |
| `Cmd+J` | Workspace (the active session is an agent) | Switch all agent panes between Chat and Terminal. The focus goes to the message box or the terminal, but stays in an editor that has it. No effect for a shell |
| `Cmd+P` | Workspace | Open file search modal |
| `Cmd+Shift+F` | Workspace | Toggle the cross-file text search |
| `F5` / `Ctrl+Shift+V` | Workspace | Start a voice take in the focused editor or the terminal; stop it while it records; add a take while the tray is open |
| `?` | Workspace (not in a text input) | Toggle the shortcut sheet |
| `Cmd+W` | Workspace (editor focused) | Close the focused editor tab; closing the last tab in a **non-last** group removes the now-empty group (the final group stays, empty) |
| `Cmd+W` | Workspace (terminal focused) | Close the focused terminal tab (`closePane`) — the session keeps running |
| `Cmd+W` | Workspace (tasks focused) | Close the tasks tab (`closeTasks`) |
| `Cmd+W` | Workspace (empty non-last group active) | Close the empty group (`closeGroup`) |
| `Cmd+W` | Workspace (another focus, such as the explorer) | Close the active editor tab; with none, no-op (does not close browser tab) |
| `Cmd+Shift+V` | Workspace (previewable tab active) | Cycle the **active tab's own** view: edit → split → preview → edit (per-tab, via `setTabView`) |
| `Cmd+C` | Workspace (explorer focused, not in a text field) | Copy selected file path |
| `Cmd+S` / `Ctrl+S` | Editor, preview, explorer | Save the file of the active tab. In a terminal `Ctrl+S` goes to the terminal |
| `Cmd+F` | Editor | Find in the file |

## Diff Shortcuts

| Shortcut | Action |
|----------|--------|
| `j` / `k` | Next / previous change |
| `[` / `]` | Previous / next file of a compare, or of the Changes list |

## Task Graph Shortcuts

| Shortcut | Action |
|----------|--------|
| `/` | Search |
| `c` | Collapse or expand the selected task |
| `Shift+C` / `Shift+E` | Collapse / expand all |
| Tab / `Shift+Tab`, arrows, Home, End | Move the selection |
| Enter | Open the task |
| Escape | Deselect |

## File Explorer Shortcuts

| Shortcut | Context | Action |
|----------|---------|--------|
| Arrow keys, Home, End | Explorer | Navigate; `→` opens a folder, `←` closes it |
| Letters | Explorer | Go to the next name that starts with them |
| `Space` | Explorer | Open the file, or open / close the folder |
| `F2` / `Enter` | Explorer | Inline rename |
| `Delete` / `Cmd+Backspace` | Explorer | Delete the selected files, after a question |

## Terminal Shortcuts

| Shortcut | Context | Action |
|----------|---------|--------|
| `Cmd+C` | Terminal (text selected) | Copy selected terminal text |
| `Ctrl+Shift+C` | Terminal (non-macOS) | Copy selected terminal text |

## Cmd+W Interception

Workspace uses a best-effort `Cmd+W` interception strategy:

1. **Keydown capture**: event listener on the capture phase intercepts `Cmd+W` before the browser processes it
2. **Keyboard Lock**: on supporting browsers in secure contexts, requests `Keyboard Lock` for `KeyW` so the browser yields the key entirely
3. **Priority**: quick open > empty group that is not the last (`closeGroup`) > focused terminal, tasks or editor tab > active editor tab > no-op
4. **Empty surface**: when no tab is focused and the active group is the last (empty) group, `Cmd+W` is consumed as a no-op to prevent browser tab close
