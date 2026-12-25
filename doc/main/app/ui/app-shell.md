# App Shell

Top-level application chrome: top bar, clock, project selection, rhythm pulse, and single-workspace host.

## Owns

- Top bar (desktop only) — project name + next session that needs the user + provider quota rail + global controls + clock
- Clock with dark pill styling and rhythm pulse trigger
- Project selection and ordering
- Single Workspace rendering keyed by active project
- The App-owned top-bar slot the workspace portals its global voice control into
- The mobile usage indicator node handed down to the workspace (the mobile chrome that places it is [Mobile](mobile.md)'s)

## Does Not Own

- Workspace content (see [workspace/overview.md](workspace/overview.md))
- Keyboard shortcuts (see [keyboard.md](keyboard.md))
- Attention feed (see [notifications.md](notifications.md) and `useAttention.ts`)

## Related Code

`ui/src/App.tsx`, `ui/src/components/NextUp.tsx`, `ui/src/components/UsageQuotaRail.tsx`, `ui/src/components/MobileUsageIndicator.tsx`, `ui/src/components/UsageCards.tsx`, `ui/src/components/usageModel.ts`, `ui/index.html`, `ui/public/manifest.webmanifest`

## Shell Architecture

The app is a single-workspace shell — no view switcher, no Monitor tab, no separate Tasks view. App.tsx renders one `<Workspace>` component keyed by the active project. The project list with attention badges lives inside the workspace sidebar.

### Top Bar

Top bar (hidden on mobile via `useIsMobile()` conditional rendering, 40px height):
- Left: active project name or "YACO"
- Center: the strip of the next session that needs the user
- Right: Claude/Codex quota rail, global voice control (desktop), notification bell, channels button, theme toggle, Clock component (dark pill style)

### Next Session

`NextUp` shows the first item of **Needs you** that has a session, in the order of the bell, but not the session on the screen: its name, what it asks, and how many more wait. A click or `Cmd+Ctrl+0` opens it, as a click on its row in the bell does; the click does not take the focus itself. With nothing to show, the strip is not there and its place stays empty. While a pointer or the focus is on the strip, its session does not change, until a click opens it: then the strip shows the next one, so clicks without a move of the mouse go through all that wait. The second click of a double click does nothing.

The strip gets the width that the quota rail and the controls leave, 560 px at most. Below 200 px it is not shown. The parts beside it do not move when it comes or goes.

### Usage Quota Rail

From 1400 px the rail shows each window with the time to its reset. Below that width each provider shows only its tightest window, the one with the highest percentage, also with the time to its reset. The rail is never cut.

The desktop rail consumes only the normalized provider/window contract from `yaco agent usage`: Claude Session, Weekly, and Fable plus Codex Weekly; scoped Codex Spark remains in the details popover. Each visible cell is a left-to-right percentage fill, while the details view preserves every reported window, plan, provider error, check time, and exact reset time. Under the usage cards, an **Accounts** section lists the saved logins of each provider by email, with an active badge and the same quota windows as the rail; **Use** switches the machine-wide login, and **Save** shows when the live login has no profile. An open page polls the quota every 60 seconds, and each poll saves a changed live login; a usage card shows the reason when that save fails. When a provider gives no new numbers (rate limit, network error, timeout), the last ones stay: the card shows the error above them and the time of their check, and the rail and the Accounts section show them dimmed, with both in the tooltip. The mobile usage sheet has no Accounts section.

The rail loads cached usage on mount, polls every 60 seconds, and exposes one global refresh that forces both providers. A manual refresh owns its result epoch: an overlapping poll cannot replace the fresh result or make the previous quota disappear while refresh is in flight. -> See: [frontend hooks](../frontend/hooks.md#useapits) and [usage routes](../backend/routes.md#usage).

Grouping, tones, ordering and time formatting live in `usageModel.ts`; the per-provider cards (`UsageCards`) are shared by the desktop popover (two columns) and the mobile sheet (one), so both surfaces show the same windows from the same `useUsage()` state.

### Mobile Usage Indicator

Mobile has no top bar, so `App.tsx` passes a `usageIndicator` node into the workspace (like `notificationBell`) and `MobilePanelProjection` places it in its chrome: in the portrait header left of the bell, and in the landscape right margin between the bell and the theme toggle. The collapsed surface is one icon carrying a badge with the peak percent across providers (tone-colored, absent when usage is unavailable); tapping it opens a bottom sheet (`DialogShell` `animation="sheet"`) with the single-column cards plus the same global refresh. The portrait `PaneSwitch` is label-only for this reason — four labelled segments and four chrome icons do not both fit a phone header.

### Global Voice Control

On desktop, voice is a single **mic** in the top bar (`GlobalVoiceControl`), rendered left of the notification bell. `App.tsx` owns the one `useVoice` and passes it to the workspace, so that a dictation for Chat goes on over a project switch; a run of the tray ends with its workspace (`closeTray`). The voice targets live inside the workspace provider, but the top bar is App-level chrome, so `App.tsx` exposes a stable ref'd `<span>` slot (`voiceSlot`) and `WorkspaceScreen` `createPortal`s the mic into it. The slot is App-owned, so it survives workspace remounts. The **target selector** (icon + instance label + dropdown) lives in the `ComposeTray` header (`TargetSelector`), not the top bar.

- **Target** = the default from focus (the recently-focused kind's active instance if eligible, else the other type's, else the first eligible in order). The mic records into this default; the `ComposeTray` selector re-points the open run from it.
- **Eligibility**: an editor is a target iff its active tab is an editable file (not a diff, not a previewable file in preview mode, and not while the Tasks tab is the focused surface); a terminal is a target iff bound. The mic is disabled when nothing is eligible.
- A take's target **binds at Insert**, not at record: the tray's selector re-points the open run (`RETARGET`) at any time it is open — even mid-recording, since the transcript only routes at confirm — so it lands wherever the selector points when you Insert. An unretargeted take still lands where it was started even if focus moves. On mobile the per-pane mic is used instead (the single active pane is unambiguous). -> See: [workspace/sessions-and-terminal.md](workspace/sessions-and-terminal.md), `ui/src/components/GlobalVoiceControl.tsx`, and `ui/src/components/TargetSelector.tsx`.
- **A terminal pane in Chat** has no tray: the mic records into the draft of its composer. -> See: [chat-view.md](chat-view.md#dictation)
- **The routed transcript is a one-shot event living in retained state.** `WorkspaceScreen` holds the last confirmed take in `editorInsert` / `terminalSend` and never clears it. `lib/takeRequest.ts` gives each request out one time, by its key: a pane that mounts after the request takes it, and any later mount (tab switch back, preview toggle, a reload of the content) does not. Insert also brings the tab of its target to the front, because a tab behind another one has no pane.

### Clock

Styled as a dark pill badge (`base02` background, `base2` text, `rounded-lg`) for visual anchoring in the Solarized Light UI. Interval aligned to minute boundaries to prevent skipping quarter-hour marks.

The Clock triggers rhythm pulse at quarter-hour marks:
- `:15`, `:45` → light pulse (3 s)
- `:00`, `:30` → strong pulse (4 s)

### Rhythm Pulse

Full-viewport `pointer-events: none` overlay with radial-gradient vignette (transparent center → warm edges). Triggered by Clock minute checks, managed via `pulseType` state + `setTimeout` auto-clear. Guards: only fires when tab is visible, dedup via `lastPulseMinRef`.

CSS animation (`rhythm-pulse` keyframe in `index.css`) animates opacity for smooth fade. `prefers-reduced-motion` respected via `[data-rhythm-pulse]` selector.

### Project Selection

- `Cmd+1` through `Cmd+9` switch projects by sidebar order
- Holding `Cmd` displays index hints (1–9) after the project name in `ProjectList`, so the correct shortcut is visible before pressing
- Selected project persisted in localStorage key `yaco-ui-state`
- Project order persisted server-side via `POST /api/projects/reorder`; each open page takes a new order with the next `projects` signal

### State

- `yaco-ui-state` stores `{ project }`
- App-level bridge state: `visibilityReport` and `attachIntent`. The workspace's visibility report (the focused terminal's session + whether that terminal is on screen) derives the `activeTarget` whose "Your turn" items `useAttention` acks (the toast still shows); `attachIntent` routes a clicked attention item to its project + session. `voiceSlot` is the top-bar element the workspace portals `GlobalVoiceControl` into.

## PWA Shell

The app is installable as an iPhone home-screen web app:

- `ui/public/manifest.webmanifest` — app name, icons, display mode
- `apple-touch-icon.png` — 180×180 iOS home screen icon (YACO mark on `#e3f2e7`)
- `icon-192.png`, `icon-512.png` — standard PWA icons (same style)
- Render `favicon.svg` at each PNG size with a solid `#e3f2e7` background. This fills the transparent corners before iOS applies its mask.
- `apple-mobile-web-app-capable` and `apple-mobile-web-app-status-bar-style` meta tags
- `viewport-fit=cover` in viewport meta tag — enables `env(safe-area-inset-*)` for notch/gesture-zone padding
- Theme color: `#eee8d5`, dark `#00212b`

### Safe-Area Handling

The terminal key bar and the chat composer keep space for the iPhone home indicator (`--kb-safe-bottom`, else `env(safe-area-inset-bottom)`).

For installed/mobile use, `npm run start:app` builds the UI and has the Hono server serve everything from one origin on `:3001`.

## An old page, and an error while drawing

- **A deploy removes the files of the old build.** A page from before it fails when it first needs a file that loads later, for example the terminal. `lib/staleBuild.ts` then loads the page again, one time in 10 s, and the page has the new build. While the page shows "Loading the new version…", `useFrozenHistory` leaves the history alone, because `history.go` cancels a reload whose document has not come yet. After 3 s that view has a Reload button. The view and the drafts are in the storage of the browser, so they stay. The Chat and the Markdown preview load ahead (`lib/loadAhead.ts`), about 2 s after the load event when the page is idle, so a page has them before a deploy, and they draw at once at the first use (`lib/lazyAhead.ts`). A failure there loads nothing again. The 404 of a file has `Vary: *`, because Safari keeps that of a preloaded script also after a reload.
- **Any other error while drawing** shows a message and a Reload button (`AppErrorBoundary`). Without it React removes the whole app and the page is blank.
- Tests: `ui/tests/e2e/stale-page.spec.ts`.
