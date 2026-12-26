# Design System

Visual design language: colors, typography, iconography, and spacing.

## Owns

- Color palette and token definitions
- Typography and font choices
- Iconography conventions
- Spacing and layout tokens

## Does Not Own

- Component behavior (see [workspace/](workspace/) and other spec pages)
- Component implementation (see [../frontend/components.md](../frontend/components.md))

## Related Code

`ui/src/index.css`, `ui/src/lib/theme.ts`, `ui/src/lib/skin.ts`, `ui/src/skins/`, `ui/src/lib/editorTheme.ts`, `ui/src/tasks/graphType.ts`

## Themes

Solarized is in `index.css` and is the default. Each other theme is one folder in `ui/src/skins/`: `index.ts` (id, name, sample colors for the picker) and `skin.css` (the same tokens for `:root[data-skin="<id>"]`, light, and with `[data-theme="dark"]`, dark). Delete the folder and the theme is gone.

- The palette button (`SkinPicker`) beside the sun and moon picks the theme; the sun and moon switch between its light and dark side. Both are kept for each browser.
- `localStorage['yaco-skin']` holds the id and the CSS. The script in `index.html` applies it before the first paint; after the start `refreshSkin` takes the CSS of the current build, or Solarized when the theme does not exist any more. Without a picked theme no theme CSS is loaded.
- A theme sets each `--sol-*` color that `:root` and `[data-theme="dark"]` set. The names are roles: `--sol-blue` is "selected or a link" in each theme. It can also set `--sol-ansi-contrast` (the lowest contrast of a text in the terminal), `--font-ui`, `--elevation-*` and `--round`. It loads no font: Blueprint and Control room use the text font of the system (SF on Apple platforms), Mulberry uses Instrument Sans.
- The large surfaces of a theme are near neutral, with a trace of its hue; the hue is in the button, the selection, the active tab, the focus and the bubble of the user. Blueprint is white paper with blue (at night blue-black), Mulberry warm paper with violet, Control room neutral gray with teal. A theme has one such hue: the link, the button, the selection and the focus are the same color. Where that is not blue, `--sol-ansi-blue` and `--sol-ansi-cyan` keep the blue and the cyan of the terminal.
- Color is for what must lead the eye. In a theme, bold text (`--sol-strong`), links and code have a color; in Chat and a preview, list marks, quotes and italic text have the color of the text or of side text. Names and operators in code have the text color (a preview colors a name where it is defined, the editor each function), and `--sol-syntax-*` gives keywords, strings, numbers, types and functions one color each. In Solarized these tokens point to its original accents.
- `--sol-tint-*` is a color that goes behind text (a diff, a selected row, a search hit, a question). In a theme it is lighter or darker than the accent with the same name; in Solarized the two are equal.
- Contrast alone does not make a page easy to read. `skins.test.ts` holds these limits: main text 7:1 or more and below 11:1; the heading 1.3 times the contrast of the text, and the text 1.6 times that of side text; accents 4.5:1 or more, but by day not above 6:1, because a darker one looks brown or black and not like a color; a border below 1.5:1; side text 4.4:1; side text, links and state words on a selected session 4:1; a comment in code 4:1; a quota number on its bar 3.7:1; `--sol-muted` 2.8:1; the 16 terminal colors 3:1; the chroma of a surface; and the distance between "works" or "selected" and "waits", "failed" or "your turn" with red-green weakness.
- `theme-color` is `--sol-bg` of the theme in use. The manifest is static, so the splash screen of the installed app is Solarized.

`SHOTS=<folder> SHOTS_SKIN=<id>` makes the pictures of `tests/e2e/design/shots.spec.ts` in a theme.

## Color Palette

This section gives the values of Solarized; the meaning of each token is the same in all themes.

VS Code Solarized Light theme adapted for web. The Solarized themes keep their original values; a new look is a new theme.

### Base Solarized Colors

| Token | Hex | Usage |
|-------|-----|-------|
| base03 | `#002B36` | — |
| base02 | `#073642` | — |
| base01 | `#586E75` | Primary text, body content |
| base00 | `#657B83` | Secondary text |
| base0 | `#839496` | Muted text |
| base1 | `#93A1A1` | Placeholder text |
| base2 | `#EEE8D5` | Sidebar background, panel backgrounds |
| base3 | `#FDF6E3` | Editor background, main content background |
| yellow | `#B58900` | Folder change indicator dots |
| orange | `#CB4B16` | — |
| red | `#DC322F` | Diff deletions, error states |
| magenta | `#D33682` | — |
| violet | `#6C71C4` | — |
| blue | `#268BD2` | Links, selection tint, active states |
| cyan | `#2AA198` | Keywords, markdown file icons, the ring of a session that works |
| green | `#859900` | Diff additions |

### Derived UI Colors

| Token | Value | Usage |
|-------|-------|-------|
| Border | `#ddd6c1` / `#00212b` | Panel borders, section headers |
| Resize handle | `--sol-border`; `--sol-accent`, 3px (2px in a gap), below a resting pointer and during a drag | 1px |
| Tab | `--sol-subtle-bg-active` active, none inactive | Editor tabs |
| Selection | `#268BD2` at 30% | Editor and terminal text selection |
| Focus ring | `#268BD2` at 50% | Input focus indicators |

### Applying Tokens

Most components apply Solarized tokens via inline `style={{ color: 'var(--sol-…)' }}`. When using a Tailwind utility with a CSS variable, use the **v4 paren shorthand** — `bg-(--sol-accent)`, `text-(--sol-base01)` — which wraps the value in `var()`. The square-bracket form `bg-[--sol-accent]` is **not** wrapped in Tailwind v4: it compiles to `background-color: --sol-accent` (invalid → silently no color). Literal arbitrary values like `bg-[#268bd2]` still work in brackets.

### Semantic Text Color Scale

Text uses **theme-split semantic tokens** (resolved per `[data-theme]`), not the raw base colors above. Picking the right tier is a two-question test — *is this the main thing in its area, or a companion to something else?* and *must it be read, or just glanced at?*

| Token | Light / Dark | Role | WCAG (on bg / editor-bg) |
|-------|--------------|------|--------------------------|
| `--sol-text-dark` | `#073642` / `#93a1a1` | Strongest primary: active names, dialog titles, current file | AA+ |
| `--sol-text` | `#586e75` / `#839496` | **Default "you read this":** body, empty states, dialog bodies/hints, status messages, section labels, inactive controls, names | AA both themes |
| `--sol-text-faint` | `#889392` / `#6a8088` | **Ambient companion ("glance"):** paths beside filenames, timestamps, counts, nav glyphs, tab suffixes, detail-panel meta, chart ticks, gitignored filenames, placeholders | sub-AA by design (~2.6–4.0) |
| `--sol-text-dim` | `#657b83` (fixed) | Controls / icons / diff body / chrome — **not** a readable-text role | varies; **fails AA on dark editor-bg (~3.4)** |
| `--sol-muted` | `#93a1a1` / `#586e75` | Decorative chrome, icons, skeletons | sub-AA |
| `--sol-text-disabled` | `#93a1a1` / `#506872` | Disabled controls (replaces opacity-only fades); reads "off" but visible | ~2.5 (intentional) |

**Rules & pitfalls:**
- Non-primary text is a **two-tier scale**: `--sol-text` (read it) → `--sol-text-faint` (ambient). There is **no `--sol-text-secondary`** — in light it would be the same `#586e75` as `--sol-text`.
- Sidebar primary/secondary hierarchy is driven by **font-weight** (names get `font-medium`, matching Projects/file-tree), not by darkening the primary — keep primary tone consistent across the sidebar so Changes/Sessions don't read heavier than Projects.
- Do **not** use `--sol-text-dim` for must-read text: it is fixed `#657b83` and only ~3.4:1 on the dark editor surface. Use `--sol-text` (must-read) or `--sol-text-faint` (ambient) instead.
- Section-header hover uses a neutral header-bg darken/lighten (`.section-header-bar`), **not** `--sol-hover-bg` (the warm list-selection tint, which flashes a bright band across the full-width bar).

## Typography

- **UI font**: `Instrument Sans`, `--font-ui`. The files are in `ui/src/fonts/` (variable weight 400 to 700; the license is `ui/public/fonts/OFL-instrument-sans.txt`). `index.html` preloads the Latin one, so it is normally there before the first paint.
- **Mono font**: platform-split via `--font-mono`. **Apple platforms** keep native **SF Mono** (reached through `ui-monospace` — SF Mono is system-restricted and can't be self-hosted or name-matched on the web); an early inline script in `index.html` sets `--font-mono: ui-monospace, 'SF Mono', Menlo, monospace, var(--font-cjk)` when `navigator.platform`/UA is Mac/iOS. Chrome does not know `ui-monospace`, so it shows Menlo. **Everywhere else** the CSS default is self-hosted **JetBrains Mono** (`@fontsource/jetbrains-mono`, woff2 bundled, local-first/no CDN) — fixing the old bare-`monospace`/DejaVu fallback. xterm can't read CSS vars, so `Terminal.tsx` reads the *resolved* `--font-mono` at init to match.
- **Chinese**: `--font-cjk`, at the end of each font list, after the generic font: PingFang SC on Apple platforms, Noto Sans CJK SC on Linux. The page is `lang="en"`, so a list without it shows Japanese glyphs and punctuation on Linux; with it, Japanese text has the Chinese forms there. A theme that sets `--font-ui` ends it with `var(--font-cjk)`.
- **Body text**: `#586E75` (base01) — deliberately darker than raw Solarized `#93A1A1` for readability
- **Editor**: CodeMirror 6 with Solarized Light syntax theme (its own line-height metrics — not the `--lh-*` tokens below)
- **Terminal**: xterm.js with Solarized Light terminal colors, through `buildXtermTheme`; the grays and the bright ones are `--sol-ansi-*`

### Figures

Numbers that stand below each other or that change in place (counts, ages, quotas, table cells) are `tabular-nums`; the "1" of the UI font is narrow without it. The mono font is for code, commands and the terminal, not for numbers.

### Section Headers

A section header (`SectionHeader`) is sentence case in `text-ui-md` semibold on `--sol-header-bg`. Its icons are faint until hover, a pressed one has `--sol-subtle-bg-active`, and its count has no fill.

### List Rows

A row of projects, files, changes, sessions or history is a `.list-row`: 4px from the edge of the panel, radius 5px, hover `--sol-hover-bg`. `data-selected` gives the blue wash and a 2px bar at the left, `data-open` a weaker wash. The bar takes no width, so a selected row does not move its text. An icon stands in a `.list-row-icon`, 16px wide.

### Line-Height Tokens

`--lh-tight: 1.3` (compact multi-line: tooltips) and `--lh-normal: 1.5` (wrapped body: compose transcript/textarea, diff content). **Applied only to genuinely multi-line / wrapping text** — single-line fixed-height rows, icon/badge geometry (`lineHeight: 1`), xterm, and the CodeMirror editor set no `--lh-*` (they have their own tuned metrics). Don't blanket-apply line-height to chrome rows.

### Font-Weight

One vocabulary: Tailwind `font-{normal,medium,semibold,bold}` classes (= 400/500/600/700). Don't hardcode inline `fontWeight: <number>`. Exception: SVG `<text fontWeight={…}>` in the task graph (presentation attribute, can't take a class).

### Font-Size Token Scale

All UI font sizes flow from one named scale, declared as `@theme static` in `index.css` so every token emits to `:root` (the `static` keyword is load-bearing — a plain `@theme` tree-shakes any token Tailwind sees no class candidate for, which would break the inline `var()` path).

| Token | px | Role |
|-------|----|------|
| `--text-ui-2xs` | 10 | badges, counts, micro-labels, kbd hints |
| `--text-ui-xs` | 11 | dense meta, secondary counts |
| `--text-ui-sm` | 11 | secondary chrome |
| `--text-ui-md` | 12 | default UI text, list rows, section headers |
| `--text-ui-lg` | 13 | body, editor-adjacent, compose |
| `--text-ui-xl` | 14 | emphasis, dialog titles |
| `--text-ui-2xl` | 16 | screen / section titles |

**Applying:** Tailwind class `text-ui-sm` (the `@theme` token auto-generates a font-size-only utility — no injected line-height) **or** inline/CSS `var(--text-ui-sm)`. Both resolve from the same token. **Do not** hardcode `text-[Npx]` or numeric `fontSize`.

**Exceptions (intentionally not tokenized):**
- **xterm** (`Terminal.tsx`) — its `fontSize` is a canvas option; CSS `var()` can't resolve in canvas text.
- **Task graph** (`tasks/graphType.ts`) — a deliberate second source of numeric sizes because canvas `ctx.font` measurement (title width, rail width) parses a string itself and can't read `var()`. SVG `<text>` and the canvas measurement share these constants so render and measurement stay in sync; `RAIL_CHAR_W` is derived from `RAIL_FONT_SIZE` so a font edit can't desync them.
- **Decorative / relative-`em`** — the ASCII-QR `<pre>` (geometry, not type), the empty-state emoji glyph, markdown heading `em` sizes, and the notification toast's `0.875em` body.

## Iconography

### File Type Icons

Seti icons and colors: `SETI_COLORS` in `ui/src/components/fileExplorerIcons.tsx`.

### Git Status Badges

File tree badges for changed files:

| Status | Badge | Color |
|--------|-------|-------|
| M (Modified) | `M` | Yellow |
| A (Added) | `A` | Green |
| D (Deleted) | `D` | Red |
| U (Untracked) | `U` | Green |

Folders containing changed files show a yellow dot indicator.

### Session Provider Icons

| Provider | Icon |
|----------|------|
| Claude | `/public/claude-code-symbol.svg` |
| Codex | Inline SVG |
| Shell | Inline SVG terminal window |

## Panes

A working pane is a `.pane-sheet` on the ground of the page: `--sol-editor-bg`, a `--sol-border` line, radius 9px, and its tabs inside it. The active one has `--elevation-1`. The gap between two sheets is their resize handle. The sidebars stand on the ground without a box. A tab is a `.pane-tab`, 24px high, and the active tab has `--sol-subtle-bg-active`.

## Floating Surfaces

Menus, popovers and dialogs are opaque: `--sol-float-bg`, a `--sol-border` line and `--elevation-2` (menu) or `--elevation-3` (popover, dialog). A menu is `.menu` with `.menu-item` rows of 24px (on touch `--touch-row`, and 40px with a gap before it for a red item). A `MenuDivider` stands before a destructive item at the end.

## Native Controls

The dark theme sets `color-scheme: dark`, so native inputs, pickers and scroll bars are dark too.

## Corner Radius

Each px radius is `calc(Npx * var(--round))`, and the `rounded-*` classes follow it. `--round` is 1 in Solarized. The SVG shapes of the task graph do not follow it.

## Spacing

- Panel padding: `8px`
- Section gap: `4px`
- Resize handle: inside a pane a `1px` line, `9px` to grab. Between two panes the `2px` gap, `12px` to grab
- Terminal pane padding: `3px` symmetric (no extra right-side gutter)

## Motion

Motion answers an action: `--transition-fast` for hover, menus and dividers, no transition for pressed. An animation without an end moves only `opacity` or a small spinner, never a background or a shadow. A state that lasts has a still mark: a session that works is an open ring (`StateMark`). With `prefers-reduced-motion` each animation runs one time and at once.

## Markdown Preview

`.markdown-preview` class in `index.css`:
- Heading hierarchy with bottom borders (h1, h2)
- Ordered/unordered list markers restored (global reset removes them)
- Inline code: red foreground (`--sol-code-fg`, `#a31515` in light), light background, 0.93em in the preview and in the chat: the x-height of the text beside it
- Code blocks: `#EEE8D5` background with border, horizontal-only overflow (`overflow-x: auto; overflow-y: hidden`) with `overscroll-behavior-x: contain` so vertical wheel events propagate to the parent
- `text-autospace: normal`, also in the bubbles of the chat: a gap between Chinese and Latin letters or digits that a copy does not have. Not in code and diagrams. A browser without it shows no gap
- Syntax tokens colored to match Solarized scheme
- Tables wrapped in `.table-scroll` div (`overflow-x: auto`) for horizontal scrolling when content exceeds container width
- Blockquotes, images styled for readability
- Images and videos forced to `display: inline-block; vertical-align: middle;` to override Tailwind preflight's `display: block` — without this, READMEs that pack multiple `<img>` tags inside a single `<p align="center">` (badge rows, screenshot grids) wrap each image onto its own line. `max-width: 100%; max-height: 100%;` keeps oversized assets contained.

## Git Diff Gutter

Diff gutter indicators in the CodeMirror editor. Styles defined in `diffGutter.ts` using CSS vars.

### Gutter

- Gutter width: ~8px, placed left of line numbers
- Visual bar: 3px wide, right-aligned inside gutter

### Marker Colors

| Type | Bar color | Line tint |
|------|-----------|-----------|
| Added | `green` (`#859900`) | `--sol-tint-green` at 6% |
| Modified | `blue` (`#268BD2`) | `--sol-tint-blue` at 6% |
| Deleted | `red` (`#DC322F`) triangle | None |

### Inline Popup

- Background: `--sol-editor-widget-bg`
- Border: `1px solid` `border` (`#DDD6C1`)
- Left accent border: 3px in hunk type color
- Max height: ~300px with overflow scroll
- Deleted rows: red text, red-tinted background
- Added rows: green text, green-tinted background
- Context rows: muted text (`base0`)
