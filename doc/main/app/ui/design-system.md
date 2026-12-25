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

`ui/src/index.css`, `ui/src/lib/theme.ts`, `ui/src/lib/editorTheme.ts`, `ui/src/tasks/graphType.ts`

## Color Palette

Solarized, light and dark. The gray scale (base03 to base3) is the original one and is the same in both themes. The accents have the Solarized hue, but each theme has its own lightness, so that they can be read as text.

### Base Solarized Colors

| Token | Light | Dark | Usage |
|-------|-------|------|-------|
| base03, base02 | `#002B36`, `#073642` | same | Terminal black, clock |
| base01 to base1 | `#586E75` `#657B83` `#839496` `#93A1A1` | same | Terminal grays, dots without a state |
| base2 | `#EEE8D5` | same | Terminal white |
| base3 | `#FDF6E3` | same | Text on `--sol-accent` |
| yellow | `#735600` | `#D3A52A` | Your turn, warnings, changed files |
| orange | `#A33608` | `#F0854F` | A session waits for you |
| red | `#AE211E` | `#F2706B` | Crashed, failed, destructive |
| magenta | `#B8296D` | `#EA7FB0` | Syntax, terminal |
| violet | `#565BB0` | `#9CA0E6` | Syntax, terminal |
| blue | `#1A6AA8` | `#5FB0EA` | Selected, links |
| cyan | `#19746C` | `#45BDB3` | A session works |
| green | `#586700` | `#A3B82A` | Added, syntax |

Each accent is at least 4.5:1 on the editor and the sidebar surface. Text on a filled accent (badge, pressed toggle, danger button) is `--sol-editor-bg`: it is light in the light theme and dark in the dark theme. `--sol-accent` (`#1F74B5` in both themes) is the fill of a primary button, and its text is `--sol-base3`. Text and icons use `--sol-blue`, never `--sol-accent`.

### Derived UI Colors

| Token | Value | Usage |
|-------|-------|-------|
| Border | `#ddd4bc` / `#124552` | Panel borders, section headers |
| Sidebar, header, tab bar | `--sol-bg`: `#f4eddb` / `#00212b` | Chrome surfaces |
| Resize handle | `--sol-border`; `--sol-accent`, 3px, below a resting pointer and during a drag | 1px |
| Tab | `--sol-subtle-bg-active` active, none inactive | Editor tabs |
| Selection | `--sol-editor-selection-bg`; `--sol-blue` at 28% in the terminal | Text selection |
| Focus ring | `--sol-blue`, 2px | Keyboard focus |

### Applying Tokens

Most components apply Solarized tokens via inline `style={{ color: 'var(--sol-…)' }}`. When using a Tailwind utility with a CSS variable, use the **v4 paren shorthand** — `bg-(--sol-accent)`, `text-(--sol-base01)` — which wraps the value in `var()`. The square-bracket form `bg-[--sol-accent]` is **not** wrapped in Tailwind v4: it compiles to `background-color: --sol-accent` (invalid → silently no color). Literal arbitrary values like `bg-[#268bd2]` still work in brackets.

### Semantic Text Color Scale

Text uses **theme-split semantic tokens** (resolved per `[data-theme]`), not the raw base colors above. Picking the right tier is a two-question test — *is this the main thing in its area, or a companion to something else?* and *must it be read, or just glanced at?*

| Token | Light / Dark | Role | Lowest contrast |
|-------|--------------|------|-----------------|
| `--sol-text-dark` | `#073642` / `#e4e0d0` | Strongest primary: active names, dialog titles, current file | 10.6 |
| `--sol-text` | `#3a5660` / `#adbbba` | **Default "you read this":** body, empty states, dialog bodies/hints, status messages, section labels, inactive controls, names | 6.6 |
| `--sol-text-faint` | `#52666b` / `#8aa0a7` | **Ambient companion ("glance"):** paths beside filenames, timestamps, counts, nav glyphs, tab suffixes, detail-panel meta, chart ticks, gitignored filenames, placeholders | 4.5 |
| `--sol-text-dim` | same as faint | Controls, icons, diff body, chrome | 4.5 |
| `--sol-muted` | `#93a1a1` / `#586e75` | Decoration and skeletons, never text | 2.2 |
| `--sol-text-disabled` | `#93a1a1` / `#506872` | Disabled controls | 2.2 |

The base grays are not text colors: they do not change with the theme.

**Rules & pitfalls:**
- Non-primary text is a **two-tier scale**: `--sol-text` (read it) → `--sol-text-faint` (ambient). There is **no `--sol-text-secondary`** — the weight and `--sol-text-faint` give the levels.
- Sidebar primary/secondary hierarchy is driven by **font-weight** (names get `font-medium`, matching Projects/file-tree), not by darkening the primary — keep primary tone consistent across the sidebar so Changes/Sessions don't read heavier than Projects.
- Section-header hover uses a neutral header-bg darken/lighten (`.section-header-bar`), **not** `--sol-hover-bg` (the warm list-selection tint, which flashes a bright band across the full-width bar).

### One Meaning for Each Color

In the chrome and in the chat a color says the state of something: orange waits for the user, cyan works, yellow is "your turn" or a warning, red failed, blue is selected or a link. Usage below 80% and the emphasis in chat prose use the text scale. In the chat status bar only the permission mode, the background work and a low context have a color.

## Typography

- **UI font**: `Instrument Sans` (loaded via Google Fonts, without a block of the first paint: the system font shows until it is there), `--font-ui`.
- **Mono font**: platform-split via `--font-mono`. **Apple platforms** keep native **SF Mono** (reached through `ui-monospace` — SF Mono is system-restricted and can't be self-hosted or name-matched on the web); an early inline script in `index.html` sets `--font-mono: ui-monospace, 'SF Mono', monospace` when `navigator.platform`/UA is Mac/iOS. **Everywhere else** the CSS default is self-hosted **JetBrains Mono** (`@fontsource/jetbrains-mono`, woff2 bundled, local-first/no CDN) — fixing the old bare-`monospace`/DejaVu fallback. xterm can't read CSS vars, so `Terminal.tsx` reads the *resolved* `--font-mono` at init to match.
- **Body text**: `--sol-text`
- **Editor**: CodeMirror 6 with a Solarized syntax theme (its own line-height metrics — not the `--lh-*` tokens below)
- **Terminal**: xterm.js; its 16 colors come from the same tokens (`buildXtermTheme`), so each chromatic one is at least 4.5:1 on the editor surface. The 256-color and RGB colors of a program stay as they are

### Figures

Numbers that stand below each other or that change in place (counts, ages, quotas, table cells) are `tabular-nums`; the "1" of the UI font is narrow without it. The mono font is for code, commands and the terminal, not for numbers.

### Section Headers

A section header (`SectionHeader`) is sentence case in `text-ui-md` semibold with a line above it. Its icons are faint until hover, a pressed one has `--sol-subtle-bg-active`, and its count has no fill.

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

### Terminal Contrast Floor

xterm moves each text color that is below 3:1 (Codex: 5:1) on its own background, and dim text below half of that: `minimumContrastRatio` in `providerUi.ts`.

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

A working pane is a `.pane-sheet` on the ground of the page: `--sol-editor-bg`, a `--sol-border` line, radius 9px, and its tabs inside it. The active one has `--elevation-1`. The gap between two sheets is their resize handle. The sidebars stand on the ground without a box, and a thin line separates their sections. A tab is a `.pane-tab`, 24px high, and the active tab has `--sol-subtle-bg-active`.

## Floating Surfaces

Menus, popovers and dialogs are opaque: `--sol-float-bg`, a `--sol-border` line and `--elevation-2` (menu) or `--elevation-3` (popover, dialog). A menu is `.menu` with `.menu-item` rows of 24px (40px on touch). A `MenuDivider` stands before a destructive item at the end.

## Native Controls

The dark theme sets `color-scheme: dark`, so native inputs, pickers and scroll bars are dark too.

## Spacing

- Panel padding: `8px`
- Section gap: `4px`
- Resize handle: `9px` to grab. Between two panes it is the `6px` gap, inside a pane a `1px` line
- Terminal pane padding: `3px` symmetric (no extra right-side gutter)

## Motion

Motion answers an action: `--transition-fast` for hover, menus and dividers, no transition for pressed. An animation without an end moves only `opacity` or a small spinner, never a background or a shadow. A state that lasts has a still mark: a session that works is an open ring (`StateMark`). With `prefers-reduced-motion` each animation runs one time and at once.

## Markdown Preview

`.markdown-preview` class in `index.css`:
- Heading hierarchy with bottom borders (h1, h2)
- Ordered/unordered list markers restored (global reset removes them)
- Inline code: `--sol-code-fg` on `--sol-code-bg`
- Code blocks: `--sol-code-bg` background with border, horizontal-only overflow (`overflow-x: auto; overflow-y: hidden`) with `overscroll-behavior-x: contain` so vertical wheel events propagate to the parent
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
| Added | `green` | `#85990010` background |
| Modified | `blue` | `#268BD210` background |
| Deleted | `red` triangle | None |

### Inline Popup

- Background: `--sol-editor-widget-bg`
- Border: `1px solid` `--sol-border`
- Left accent border: 3px in hunk type color
- Max height: ~300px with overflow scroll
- Deleted rows: red text, red-tinted background
- Added rows: green text, green-tinted background
- Context rows: `--sol-text`
