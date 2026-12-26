# Mobile

Responsive layouts, pane switching, touch handling, and mobile-specific behavior.

## Owns

- Responsive breakpoint behavior
- Mobile pane switching model
- Touch interaction patterns
- iOS/PWA viewport handling

## Does Not Own

- Desktop layout behavior (see [workspace/overview.md](workspace/overview.md))
- PWA metadata (see [app-shell.md](app-shell.md))

## Related Code

`ui/src/hooks/useIsMobile.ts`, `ui/src/components/LandscapeNav.tsx`, `ui/src/components/PaneSwitch.tsx`, `ui/src/components/MobileUsageIndicator.tsx`, `ui/src/workspace/WorkspaceScreen.tsx`, `ui/src/workspace/MobilePanelProjection.tsx`, `ui/src/components/Terminal.tsx`, `ui/src/index.css`

## Breakpoint

Mobile layout activates when either condition is true:

1. Viewport width ≤ 768px (portrait phones, small tablets)
2. Viewport height ≤ 500px **and** touch device (`pointer: coarse`) — catches landscape phones

This prevents modern phones in landscape (width 780–932px, height 375–430px) from crossing the 768px width threshold and getting the desktop multi-panel layout. The 500px height threshold cleanly separates phones (max landscape height ~480px) from tablets (min landscape height ~744px). The App.tsx top bar uses the same `useIsMobile()` hook for conditional rendering.

Both conditions are one media query. With one query for each, a phone that turns would mount the desktop layout for a moment, and lose the scroll positions and the keyboard.

`useIsLandscape()` detects `(orientation: landscape)` to select between portrait and landscape mobile layouts.

## Pane Switching Model

On mobile, the Workspace collapses from multi-column to a single full-width pane.

### Portrait

Top PaneSwitch bar (`py-2`, ~36px) with text labels: Browse | Editor | Tasks | Terminal, then the usage indicator, notification bell, and theme toggle. The segments are label-only and truncate under pressure — glyphs plus four labels plus the chrome icons overflow a 390px header.

### Landscape

Collapsible floating nav (`LandscapeNav` component) to maximize vertical space:

- **Toggle button**: 32×32px pill, positioned at the inner edge of the left margin (`calc(margin - 34px)`), below iPhone rounded corners (`top: max(env(safe-area-inset-top), 24px)`). Always visible.
- **Nav panel**: appears on toggle tap. A horizontal row of 4 pane icons that expands to the RIGHT from the toggle. Active pane highlighted in blue. Dismissed on Escape, click outside, or pane selection. Uses `menu-enter` animation.
- **Notification bell, usage indicator, theme toggle**: standalone in the right margin at the inner edge, stacked 36px apart from the toggle's vertical position. Bell panel and usage sheet open naturally toward screen center.
- **Equal margins**: both sides use `max(env(safe-area-inset-left), env(safe-area-inset-right), 36px)` — symmetric regardless of Dynamic Island orientation. Icons positioned at inner margin edge to maximize distance from iPhone rounded corners.
- **Content area**: full height, with 8 px of space at the top and bottom.

-> See: `ui/src/components/LandscapeNav.tsx`

### Workspace Panes

`Browse` | `Editor` | `Tasks` | `Terminal`

An Editor pane without a file has a button that opens the file search.

Controlled by PaneSwitch component (`MobilePanelProjection` renders the active dock). The `Files` pane stacks the workspace sidebar sections in order: Projects, Sessions, Explorer, Changes. The projects are pills that wrap to three rows at most; with more, the last pill (`+N`, with the unread sum of the hidden projects) opens all of them and `Less` closes the list, as does the selection of a project. The open project is always one of the visible pills. The open list scrolls with the pane (`ui/src/components/projectStrip.ts`). The open sections below it share the free height: 400 px at least for Sessions, 160 px for the others; when that does not fit (many projects, landscape), the pane scrolls. The `Editor` and `Terminal` panes **project the active instance** of their type across the whole desktop tree (mobile shows one editor and one terminal — the most-recently-focused live instance, even if its desktop group is parked in the right sidebar — with no split/open-beside affordances).

The mobile Editor pane owns a single top row: editor tabs scroll horizontally on the left, while the mic and editor view actions stay fixed on the right. The editor body itself only renders breadcrumbs and content. The mobile Terminal pane still renders a single active terminal body, which for an agent session is the [chat view](chat-view.md) unless the user picks the terminal; terminal tabs can exist in the desktop tree, but the Sessions list highlights only the session bound to the currently visible mobile terminal.

A tap on the name of the session in the Terminal pane opens the Sessions list as a sheet over it (`SessionsOverChat.tsx`). A choice, a tap beside it or the back gesture closes it.

### Auto-Switching

- Selecting a file in `Files` pane → auto-switches to `Editor`
- Opening Tasks (`Meta+Shift+T`) → auto-switches to the `Tasks` pane
- Selecting or creating a session → auto-switches to `Terminal` (terminal mounts immediately, not gated by API poll)
- Background data updates never force pane changes

### Places

Only the active pane is mounted. Each pane opens again where the user read it: the editor by its viewport line, a diff by its scroll position, change and open contexts while its text is the same (`places` in `DiffTab.tsx`), Browse by its scroll position, the chat by the block at the top. -> See: [chat-view.md](chat-view.md#scroll)

### Back

The back button and the back swipe go one step and do not leave the app: first they close what is open (dialog, sheet, menu, bell, task details, subagent), then they go to the pane that the user came from, and at last to Browse. From the files that a link in the task details opened (Show Files), back goes to that task, and from the changes that a chat opened, to that chat. In Browse with nothing open, back leaves the app. Each open layer has one entry in the history of the browser (`useBackLayer`); one that the user closes in the page takes its entry with it. A dialog that a tap beside it does not close (a form, the compose tray) stays open on back too. Only with `pointer: coarse`. Chrome on Android skips entries that a page adds before the first tap, so an app that starts in the chat, and a form after a first back, can still end with the next one.

-> See: `ui/src/hooks/useBackLayer.ts`

### Slow Network and Sleep

- Until the script is there, `index.html` shows "Loading…" after 0.7 s.
- After a sleep, the page connects its event socket again and reads all lists. A read can wait on a connection that died in the sleep. When the new socket is open and no read at all has an answer 2 s later, they are sent again, then after 4 s, 8 s and so on (`ui/src/lib/liveFetch.ts`). With HTTP/1.1 they get a new connection. With HTTP/2, as through `tailscale serve`, the browser can use the dead one again until it finds that it is dead.

## Touch Handling

### Touch Targets

A list shows much, so with `pointer: coarse` a row of one line is 26 px high: `--touch-row` in `ui/src/index.css`, for project pills, sessions, explorer, changes, commits, search results, tasks and menus. A section header is 28 px high. Controls where a wrong tap costs (allow, deny, send, the options of a question, a red menu item, Dismiss in the bell) keep a larger size. A small control with `.touch-reach` keeps its look and takes taps 8 px above and below it; an icon of a section header takes them in its header only.


### Touch Detection

`useIsTouch()` hook uses `(pointer: coarse)` media query to detect touch-capable devices (phones, tablets, touch laptops).

On touch devices: `user-select: none` is removed so iOS gesture recognition works.

### Context Menus (Long-Press)

On desktop, right-click opens context menus (file explorer, project list, session list, group tabs, dock grips). On mobile, long-press (350ms hold) triggers app-owned row/tab/terminal menus; dock grips are hidden because mobile section order is fixed by the mobile projection metadata. Implemented via the `bind()` method on `useContextMenu()`:

- 350ms hold threshold, 10px movement tolerance
- `touchend` calls `preventDefault()` to suppress the click that would otherwise follow
- Consumers spread `{...menu.bind(onOpen)}` onto target elements — handles both `onContextMenu` and touch events. Current consumers include file tree rows, project/session rows, desktop group tabs and tab-bar empty areas, mobile editor tab titles, desktop dock grips, and terminal key-bar surfaces.
- `bind()` and `Menu` attach `data-yaco-native-context-menu="disabled"`; global CSS sets `-webkit-touch-callout: none` and disables selection for those app-owned menu targets so iOS does not show its native long-press menu. Text inputs under such targets opt back into normal selection.

-> See: `app/ui/src/components/Menu.tsx`, `app/ui/src/components/useContextMenu.ts`, `app/ui/src/components/nativeContextMenu.ts`

### File Pane

- `touch-action: pan-y` for native vertical scrolling
- react-arborist handles tree navigation

### Editor

- CodeMirror handles touch input natively
- `touch-action: pan-y` on editor container

### Terminal

**Key Bar**: On touch devices (`useIsTouch()`), a `TerminalKeyBar` renders below the xterm container with special keys missing from virtual keyboards. Primary row: Esc, Tab, PgUp, PgDn, Enter (`↵`), arrows, compose launcher (`SquarePen` icon), copy (opens the pane text in a selectable box), and expand (`···`). Expandable secondary row: Ctrl, Shift, Meta/⌘ modifiers (all sticky, one-shot auto-clear), then ^C, ^D, ^B, ^O, ^A, ^E, ^U, ^K, ^W. All buttons use `flex-1` for adaptive full-width layout. Arrow keys and PgUp/PgDn support hold-to-repeat (400ms delay, 80ms interval). Modifier state is managed by Terminal and shared with `onData` — pressing Ctrl then typing a letter on the virtual keyboard sends the control character (e.g., Ctrl+A = `\x01`). Shift+Tab sends `\x1b[Z`. An arrow with modifiers sends the xterm form `\x1b[1;<n>A`–`D` in both cursor modes (`n` = 1 + Shift 1 + Meta 2 + Ctrl 4). Meta+key sends ESC prefix (`\x1b` + char), e.g., Meta+T toggles Claude Code thinking display. All key presses send escape sequences directly via the existing WebSocket input channel.

**Paste/Type Input**: The compose launcher opens the shared `ComposeTray` to type, paste, or record text for the terminal. It bypasses the paste of xterm.js, which fails on mobile: xterm uses a hidden textarea at z-index:-5 that mobile browsers cannot paste into.

**Virtual Meta → workspace shortcuts**: Certain Meta+key combos are intercepted before reaching the terminal: Meta+P opens the quick-open search, Meta+B toggles the sidebar. These dispatch a synthetic `KeyboardEvent` with `metaKey: true` so the workspace keyboard handler (`useWorkspaceKeyboard.ts`) picks them up. Other Meta combos send ESC prefix to the terminal as normal.

**iOS touch fix**: Ctrl, Shift, and expand (`···`) buttons use `onPointerDown` instead of `onClick` because the parent toolbar's `onMouseDown={preventDefault}` (needed to prevent xterm focus loss) swallows the touch-to-click chain on iOS Safari. Regular key buttons are unaffected since they fire on `onTouchStart`. The key bar root also uses the shared native-context-menu suppression marker so long-held repeat keys do not surface Safari's native callout menu. Modifier active state uses hardcoded solarized blue (`#268bd2`) via Tailwind class rather than CSS variables — CSS var-based `className` switching didn't reliably apply on iOS.

-> See: `app/ui/src/components/TerminalKeyBar.tsx`

**Mobile IME fix**: xterm v6's `_inputEvent()` silently drops spaces and symbols from Chinese mobile keyboards. The IME keydown (keyCode 229) sets `_keyDownSeen=true`, and subsequent space/symbol `input` events with `ev.composed=true` fail the guard condition `(!ev.composed || !this._keyDownSeen)`. Terminal.tsx works around this with a capture-phase `input` listener on the terminal **container** (not the textarea — same-element listeners fire in registration order, and xterm registers first, causing our flag reset to run after `onData` already set it). A companion capture-phase `keydown` listener tracks whether the key had a real keyCode (not 229); when it does, xterm handles the char via its keydown path and the fallback is skipped to prevent double input (double spaces on English mobile keyboards). Active on all devices.

**Touch scrolling** uses a synthetic event bridge:

1. Terminal captures `touchstart`, `touchmove`, `touchend` events
2. Touch deltas are converted to synthetic `WheelEvent` on xterm's screen element
3. Events go through xterm's normal wheel pipeline to tmux, which forwards them to the program in the pane when that program takes mouse input. An agent TUI does, and scrolls its own history: tmux keeps almost none for it. Each step is thus a network round trip without momentum. The [chat view](chat-view.md) is the way to read an agent on a phone
4. `stopPropagation()` on touch handlers prevents xterm v6's document-level gesture system from stealing events via `preventDefault()`
5. `touchcancel` handler for iOS Safari system interruptions (e.g. swipe to switch apps)

**Cold start refit**: On PWA cold start, the terminal container may have zero height when xterm first mounts (flex layout not yet settled). Terminal.tsx retries `fitTerminal()` + `term.refresh()` at 150ms and 500ms after mount, in addition to the `requestAnimationFrame` refit and `ResizeObserver`. The `ResizeObserver` callback also forces a repaint via `term.refresh()` to ensure xterm redraws buffer content after resize.

**Editor/preview scrolling**: MarkdownPreview uses a native passive `scroll` event listener (not React's synthetic `onScroll`). On touch devices, viewport line reporting is debounced to scroll-end (120ms) so the compositor thread stays free for native momentum scrolling. DOM queries are eliminated during scroll via cached anchor positions. -> See: [editor-and-preview.md](workspace/editor-and-preview.md#sync-architecture)

## Viewport

- `viewport-fit=cover` in viewport meta tag — required for `env(safe-area-inset-*)` to return non-zero values
- `interactive-widget=resizes-content` in viewport meta — tells Chrome to resize the layout viewport when the virtual keyboard opens (no effect on browsers that don't support it)
- `maximum-scale=1.0` in viewport meta — suppresses iOS Safari's auto-zoom on input focus so the dense layout (e.g. the 13px CodeMirror editor / contenteditable) stays at scale 1. `user-scalable` is left default, so iOS still permits manual pinch-zoom. See [Input Focus Zoom Prevention](#input-focus-zoom-prevention).
- Layout root uses `100dvh` (dynamic viewport height) instead of `100vh`
- This accounts for iOS Safari's address bar, which makes `100vh` taller than the visible area
- Content area is a flex column (`flex flex-col`) so panes get proper height via `flex: 1`

### Virtual Keyboard

When the virtual keyboard opens on mobile, the **terminal** layout must shrink so its content (cursor, TerminalKeyBar) stays visible above the keyboard. Other pages do not shrink — see scoping below.

Two mechanisms:

1. **`interactive-widget=resizes-content`** (viewport meta): Makes `dvh` shrink to exclude the keyboard, for every page. Chrome 108+, not iOS Safari.
2. **`useKeyboardViewport` hook** (Visual Viewport API + tap estimation): Detects keyboard via `fullHeight - visualViewport.height > 50px`, sets `--kb-viewport` CSS variable on `<html>`. `#root` uses `var(--kb-viewport, 100dvh)`. App root uses `h-full` (not `h-dvh`) so it inherits the constrained height. Safari 13+.

**Scope — the terminal pane only.** Mechanism 2 only overrides `#root` when the focused element is inside the terminal surface (`[data-terminal-surface]`: the `Terminal` root, which covers the xterm helper textarea, and the `ChatView` root, whose composer must stay above the keyboard). `apply()` gates `setReal`/estimate on `isTerminalContext()` and otherwise `clear()`s the override. The terminal needs it because xterm renders into a fixed canvas with an offscreen helper textarea the browser never scrolls into view. Every other input is handled natively — Android's mechanism 1 reshapes `dvh`, and iOS scrolls the focused field into view — so forcing `#root` to a JS-measured `visualViewport.height` there only fights that and leaves a blank band above the keyboard.

The resize propagates through the existing pipeline: `#root` shrinks → App `h-full` follows → flex layout reflows → terminal container shrinks → `ResizeObserver` fires → `fitTerminal()` → `sendResize()` → PTY gets new dimensions.

-> See: `ui/src/hooks/useKeyboardViewport.ts`

**iOS keyboard viewport workaround**: iOS standalone PWA may delay `visualViewport.height` updates when the keyboard opens (WebKit limitation). The hook works around this with a deferred estimation fallback:

1. **Tap detection** (touchstart/touchmove/touchend): Distinguishes taps from scrolls. Only taps inside the terminal (`.xterm`) trigger the estimate — the offscreen xterm textarea is the only input that delays the Visual Viewport on iOS PWA. Other inputs are left to native handling (no `#root` override; see scoping above). Scrolling is excluded — `touchmove` cancels the pending estimate.
2. **Deferred estimate** (300ms after tap): If `visualViewport` hasn't updated within 300ms, apply cached keyboard height (or 40% of viewport as first-open estimate). The delay avoids jitter when `visualViewport` updates quickly (estimate→real double-shift).
3. **Real value correction**: When `visualViewport` reports real height, `apply()` replaces the estimate and caches the keyboard height for future instant estimates.
4. **Pan correction** (`--kb-top`): iOS pans the page up to show the focused field and keeps that pan when `#root` shrinks. `#root` moves down by `visualViewport.pageTop`, so that it fills the visible area above the keyboard. Without this, the pan and the shrink add up to a blank band of twice the keyboard height. It applies to the estimate too.
5. **No pan on a tap**: the pan and its correction are visible, because the title bar goes up and comes back. So on iOS a tap on a textarea of the terminal surface is focused by the hook with `preventScroll`, and iOS does not pan. The first tap thus does not place the caret; a tap in the focused input does. Long presses are left to iOS.
6. **`--kb-safe-bottom`**: Set to `0px` when keyboard is open. TerminalKeyBar uses `calc(var(--kb-safe-bottom, env(safe-area-inset-bottom)) / 2)` — halved to redistribute vertical space to the portrait top bar.

Edge cases:
- Programmatic focus (`term.focus()` on mount): `focusin` handler only fires after a recent touch on a terminal area (`touchedTerminal` flag), skipping programmatic focus
- Orientation change: cache invalidated and the override removed; after 300ms `fullHeight` is measured again and the override comes back if the keyboard is still open. Nothing is measured in between, because the page and the visible area change at different times. With an open keyboard the full height is that of the page (`clientHeight`), which iOS does not shrink
- `<select>` elements: excluded (iOS opens picker wheel, not keyboard)
- Focus switching between inputs: `focusout` deferred with `setTimeout(0)` to avoid flicker
- iOS detection: `pointer:coarse` + no `navigator.virtualKeyboard` API (no user agent sniffing)

## Safe-Area

The terminal key bar and the chat composer keep space for the iPhone home indicator. See [app-shell.md](app-shell.md) for details.

## Input Focus Zoom Prevention

iOS Safari auto-zooms the viewport when an editable element receives focus if its computed `font-size < 16px`. The app keeps a dense layout (e.g. the 13px CodeMirror editor, a `contenteditable` div that a form-input font rule wouldn't cover), so instead of enlarging fonts it sets `maximum-scale=1.0` in the viewport meta. This caps auto-scaling at 1, suppressing the focus zoom across the whole page while keeping fonts at their designed size. `user-scalable` is left default, so iOS still permits manual pinch-zoom (Android honors `maximum-scale` literally and disables pinch there).

## Notices and toasts

**A notice of another session** (`components/MobileNotice.tsx`) is one line and no toast. `MobilePanelProjection` gives it a place where it covers no other button of the pane: over the title in Browse and Terminal, left of the buttons there, and at the bottom of the editor and the tasks, whose bars are all buttons. For this time it covers the name of the session in Terminal, which opens the session list, and in Browse the word "Projects", which closes that section; a scrolled Browse has it at the bottom, over what is there. At the bottom of the tasks it lies over the sheet of an open task. While a dialog is open the notice is a toast, which comes above it. In its first 600 ms a tap goes to what is below it, because the finger was on its way there. Each one goes 5 s after it came, with a timer of its own (`hooks/useNotices.ts`). Those that are there together share the line: "3 agents need you". A tap opens the session, or the bell when there are several. The open bell lies over it and has the same rows.

**Toasts** (copied, failed) come in at the top, below the bars of the pane (`UPRIGHT_TOAST_OFFSET`, `LANDSCAPE_TOAST_OFFSET` in `ui/src/App.tsx`). At the bottom they would cover the newest messages, the "New messages" pill, and Stop and Send of the chat composer. While the bell is open they come in at the bottom left. On a desktop they stay at the bottom right, 272 px wide: with the default layout they are over the session list and Send stays free. A toast with Undo or Copy has a place of its own, see [Delete](workspace/explorer-and-changes.md#delete).

## Overscroll

`overscroll-behavior: none` on html/body prevents browser swipe-back gesture and bounce effects.
