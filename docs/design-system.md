# Afe design system

This is the binding reference for every change to the web UI (`apps/web`). It
implements [ADR 0009](decisions/0009-web-ui-design-system.md), the type scale of
[ADR 0012](decisions/0012-readable-type-scale.md), the tool colours of
[ADR 0013](decisions/0013-tool-colour-coding.md), the Ink base of
[ADR 0015](decisions/0015-ink-design-language.md), the Spectrum design language
of [ADR 0021](decisions/0021-spectrum-design-language.md) and its calmer form with
liquid glass and more space, [ADR 0022](decisions/0022-spectrum-calm-liquid-glass.md)
(proposed, AFE-133). Humans and
agents follow it for **all** UI work, new features included. The rules marked
**[enforced]** are checked by `apps/web/src/design-system.test.ts`, which runs
in `pnpm test`; a violation fails CI.

Contents: [Rules](#rules) · [Principles](#principles) · [Tokens](#tokens) ·
[Glass](#glass) · [Typography](#typography) · [Layout and page anatomy](#layout-and-page-anatomy) ·
[Components](#components) · [Status language](#status-language) ·
[Patterns](#patterns) · [Adding to the system](#adding-to-the-system) ·
[UI change checklist](#ui-change-checklist)

## Rules

1. **Use the existing components and classes first.** Before writing markup or
   CSS, find the matching component or class in [Components](#components) and
   [Patterns](#patterns). A new feature should usually need little or no new CSS.
2. **No literal colours outside the token definitions.** No `#hex`, `rgb()`,
   `rgba()` or `hsl()` in any stylesheet except inside the `:root` token blocks
   of `styles.css`, and none in `.ts`/`.tsx`. **[enforced]**
3. **Every `var(--…)` must be a token defined in `styles.css`.** Do not
   invent tokens in page stylesheets or redefine them under `:root` elsewhere.
   **[enforced]**
4. **Themes are tokens, not overrides.** Only `styles.css` may contain
   `prefers-color-scheme`. A page that looks right in light mode with tokens is
   right in dark mode. The dark tokens appear twice in `styles.css` (OS setting and
   the in-app `data-theme="dark"` choice) and must stay identical. **[enforced]**
5. **Every class used in markup must be styled**, or be listed (with a reason)
   in `SEMANTIC_HOOKS` in the test. An unstyled `className` is a bug: it renders
   as browser defaults. **[enforced]**
6. **Inline `style` is for geometry only** (`left`, `top`, `width`, `height`,
   `display`, `transform`, computed from data). Never colours, fonts, spacing,
   borders or shadows. **[enforced]**
7. **Fonts come only from the tokens.** `font-family` is always `var(--font)`
   (Geist) or `var(--mono)` (Geist Mono); the only font packages are
   `@fontsource-variable/geist` and `@fontsource-variable/geist-mono`, never a
   CDN. No external `url(http…)` in CSS. **[enforced]**
8. **Text tokens meet WCAG AA** (≥ 4.5:1) on `--bg`, `--surface` and
   `--surface-2` in both themes: `--text`, `--text-2`, `--muted`, `--accent`,
   `--ok-text`, `--warn-text`, `--bad-text` and every `--<tool>-text`. Also each
   status text on its tint (`--ok-bg`, `--bad-bg`, `--warn-bg`), `--on-accent` on
   `--accent-solid`, and each tool's logo (`--<tool>-text`) on its tile.
   Changing a token value re-runs this check. **[enforced]**
9. **Strokes meet 3:1.** Every tool stroke (`--<tool>`) and status stroke (`--ok`,
   `--warn`, `--bad`) is ≥ 3:1 on all three surfaces in both themes, and `--muted`
   keeps ≥ 4.5:1 on the densest point of the ambient field. Every text token
   (`--text`, `--text-2`, `--muted`, status and tool text) keeps ≥ 4.5:1 on every
   glass tier, composited over each light of the field at its densest, and chrome
   and overlay tiers also over a "busy" backdrop (a panel over the field carrying
   15% text). Overlays over a solid ink element (modelled as all ink, with and
   without the sheen) keep `--text`, `--overlay-text-2` and `--overlay-muted` at
   4.6:1, and every overlay selector uses those two for its secondary and muted text. Glass fills stay at or above
   option C's .44 (light) and .46 (dark) (D-0050).
   **[enforced]**
10. **Every tool is complete.** Each logo in `TOOL_PATHS` (`icons.tsx`) has
    `--<tool>`, `--<tool>-text` and `--<tool>-tile` in light and dark and a
    `.t-<tool>` class. A new connector fails the build until it has its colours.
    **[enforced]**
11. **The spectrum has five jobs and no others.** `--sp-*`, `--spectrum`,
    `--aurora` and tokens built from them (such as `--mark-dot-*`) appear only in the
    selectors listed in `SPECTRUM_SELECTORS` in the test (Afe itself: the mark, the
    ambient field and the active-nav rail; selection and focus; live; Afe's
    inferences; all-tools summaries), and never in `.ts`/`.tsx`. Nothing in the
    spectrum animates except `.pulse` and `.spin`, and there are no `drift`
    keyframes. Adding a selector there is a design decision recorded in an ADR.
    **[enforced]**
12. **Colours keep their jobs.** Tool tokens (`--<tool>*`, `--t*`) never appear in
    a status rule (`.s-*`, `.si`, `.tri`, `.outcome*`, `.health*`, `.status*`,
    `.conf*`, `.gap-*`, `.severity*`, …), and status tokens (`--ok*`, `--warn*`
    including `--warn-fill`, `--bad*`, `--conf-*`) never appear in a tool rule
    (`.t-*`, `.lg*`, `.tm`, `.tool-badge`, `.tool-mark`). **[enforced]**
13. **Status is a solid shape plus a word.** `OutcomeBadge`, `HealthBadge`,
    `StatusBadge` and every status family render through `StatusWord`/`StatusMark`:
    a filled disc, a filled triangle (warn) or the spectrum ring (in progress),
    never an outline icon and never without the word. **[enforced]**
14. **No built-in environment styling.** No selector keys on environment names or
    kinds (`env-prod`, `[data-kind="staging"]`, …), and no built-in kind word as a
    label beside an environment's name (`{env.kind}`, a kind picker). Only `.pl`
    (production-like) may be styled or labelled: `EnvironmentChip` renders the
    outline chip, or the solid ink chip with a shield for production-like.
    **[enforced]**
15. **Legend wherever colour codes tools.** Every page file that renders tool
    marks (`ToolBadge`, `ToolMark`, `.t-*`) also renders `<ToolLegend>`, unless it
    is listed with a reason in `LEGEND_EXEMPT` in the test. **[enforced]**
16. **Glass has fallbacks.** `backdrop-filter` is only ever `var(--glass-blur-1|2|3)`
    or `none`, only in `styles.css`; every rule that blurs is listed in the
    `prefers-reduced-transparency` (no blur) and `forced-colors` (system colours)
    fallbacks, and the token fallbacks turn the tiers solid without
    `backdrop-filter`, for reduced transparency and for `prefers-contrast: more`.
    Each token fallback lists all three theme selectors (`:root`,
    `:root:not([data-theme="light"])`, `:root[data-theme="dark"]`) and comes after
    the theme blocks, so it wins in light and dark; reduced transparency and more
    contrast also set `--aurora: 0%`. **[enforced]**
17. **Meaning is never carried by colour alone.** Every coloured state also has
    a word, a shape or an icon.
18. **Check light and dark** for every visual change, at desktop width and at
    390px wide, and attach screenshots to the PR.

## Principles

- **Calm spectrum, liquid glass, ink.** Cool neutral greys, ink buttons, links and
  navigation, on a quiet ambient field. Sections are translucent glass panels
  (ADR 0022 reverses Ink's "a card is a section under a hairline"). Colour has
  three jobs: it says which **tool** a thing came from (the
  tool's own brand colour), it marks **status** (solid shapes in their own hues),
  and Afe's own **spectrum** marks Afe itself, focus and selection, live states,
  Afe's inferences and all-tools summaries.
- **Anything multi-hue is Afe's; anything single-hue is a tool or a status.** No
  tool is multi-hue, so focus and selection can never be read as a tool.
- **Every colour has a job, and a legend.** Wherever colour codes tools, the
  `ToolLegend` names them. Colour is never decoration. Glows are rare: the focus
  halo, a live pulse or running node, and (website) the hero's Afe tile. The
  gradient is never a wash behind text and never a bar under a title.
- **Space over density.** Generous page padding (64/56/96), 32px between panels,
  52px rows, 40px controls, a 1200px content width. Show less above the fold and
  put detail one click away (side panels, disclosures). 15px body, 14px rows,
  nothing below 12px, tabular numerals, monospace only for identifiers.
- **Say what is known and how sure Afe is.** The UI never hides uncertainty;
  it shows it quietly and consistently ([Status language](#status-language)).

## Tokens

All tokens live in `apps/web/src/styles.css`: light values in `:root`, dark
values in `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { … } }`
and again, identically, in `:root[data-theme="dark"] { … }` (the in-app theme
choice, `theme.ts`). Use the token whose **role** matches, not the one whose
colour looks right.

### Colour roles

| Token                                                     | Use for                                                                                      |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `--bg`                                                    | Page canvas                                                                                  |
| `--sidebar`                                               | Sidebar background (`--glass-1`)                                                             |
| `--surface`                                               | Inputs, the solid glass fallback, selected-cell fill                                         |
| `--surface-2`                                             | Hover rows, subtle fills, code blocks, reconciled and backfilled rows                        |
| `--surface-3`                                             | Pressed states                                                                               |
| `--border`                                                | Default hairlines (cards, tables, dividers)                                                  |
| `--border-strong`                                         | Control borders (buttons, inputs), empty meter bars                                          |
| `--text`                                                  | Primary text, titles                                                                         |
| `--text-2`                                                | Secondary text (cell content, descriptions inside cards)                                     |
| `--muted`                                                 | Labels, metadata, timestamps, placeholders (the third text level, ≥ 4.5:1)                   |
| `--ink` / `--on-ink`                                      | Ink fills and the focus outline; text on ink                                                 |
| `--accent`                                                | Links and accent text: ink                                                                   |
| `--accent-solid` / `--accent-solid-hover` / `--on-accent` | Primary button and filled-control fill (ink) and its text                                    |
| `--accent-soft`                                           | Neutral selected backgrounds                                                                 |
| `--ok` / `--ok-text` / `--ok-bg`                          | Succeeded, healthy, certain: stroke (shapes, rules), text, tint                              |
| `--warn` / `--warn-text` / `--warn-bg` / `--warn-border`  | Pending, degraded, observation gaps, probable (gold)                                         |
| `--warn-fill`                                             | Bright yellow, only for warn tints, hatches and glows                                        |
| `--bad` / `--bad-text` / `--bad-bg`                       | Failed, revoked, weak, conflict, alerts (crimson)                                            |
| `--conf-*`                                                | Confidence ramp (see [Status language](#status-language))                                    |
| `--<tool>` / `--<tool>-text` / `--<tool>-tile`            | A tool's brand colour: stroke (≥ 3:1), text (≥ 4.5:1), logo tile. Read through `.t-<tool>`   |
| `--t` / `--t-text` / `--t-tile`                           | Set by `.t-<tool>`; what tool marks, badges, legend entries and strokes read                 |
| `--sp-1`…`--sp-4` / `--spectrum`                          | Afe's spectrum: `--spectrum` is violet → blue → cyan (`--sp-2..4`); five jobs only (rule 11) |
| `--mark-dot-1..3` / `--mark-sheen-1..4` / `--mark-rim`    | The Afe mark (D-0053): its cool dot (bright on ink, deep on paper), sheen and lit rim        |
| `--glass-1` / `--glass-2` / `--glass-3` / `--glass-inset` | Glass fills: chrome, panels, overlays, chips inside glass (see [Glass](#glass))              |
| `--glass-blur-*` / `--glass-border` / `--glass-edge`      | Blur per tier, the hairline, the specular top edge                                           |
| `--glass-shadow` / `--glass-shadow-lift` / `--glass-pill` | Panel shadow, overlay and hover-lift shadow, the active nav pill and pressed segments        |
| `--tint` / `--glow-a` / `--aurora`                        | The only alphas for tints, glows and the ambient field                                       |

Tools today: `github` (ink), `ghactions` (GitHub Actions blue `#2088FF`), `argocd`
(orange-red `#FE6446`, deepened in light), `vercel` (ink), `terraform` (violet).

### Type, space, shape, depth, motion

| Group         | Tokens                                                                                                                                                                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Font families | `--font` (Geist), `--mono` (Geist Mono)                                                                                                                                                                                                      |
| Font sizes    | `--fs-xs` 12px (counts, overlines) · `--fs-sm` 13px (badges, labels, meta, table heads) · `--fs-md` 14px (controls, dense rows) · `--fs-base` 15px (body) · `--fs-lg` 18px (section titles) · `--fs-xl` 30px (page titles)                   |
| Line height   | `--lh` 1.55 (running text) · `--lh-dense` 1.45 (rows, cells, callouts) · `--lh-tight` 1.25 (headings)                                                                                                                                        |
| Spacing       | `--space-1` 4px · `--space-2` 8px · `--space-3` 12px · `--space-4` 16px · `--space-5` 24px · `--space-6` 32px (between panels) · `--space-7` 48px · `--space-8` 64px (page top) · `--space-9` 96px (page bottom)                             |
| Radius        | `--radius-pill` (buttons, chips, badges) · `--radius-sm` 10px (inputs, nav items, matrix cells) · `--radius` 14px (callouts, inline forms) · `--radius-lg` 20px (panels, legend) · `--radius-xl` 28px (overlays, dialogs)                    |
| Sizes         | `--control-h` 40px · `--row-h` 52px (table and entity rows) · `--content-w` 1200px (`.page`)                                                                                                                                                 |
| Elevation     | Glass: `--glass-shadow` (panels), `--glass-shadow-lift` (overlays, hover lift), `--glass-edge` and `--sheen` (the specular edge) · `--shadow-sm` (pressed segments) · `--shadow-ink` (primary button) · no glows at rest                     |
| Motion        | `--dur` 120ms · `--ease`; respect `prefers-reduced-motion` (handled globally)                                                                                                                                                                |
| Layout        | `--dialog-w` (confirmation dialog width) · `--sidebar-w` · `--topbar-h` · `--sticky-top` (use for any `position: sticky` offset) · `--legend-h` (height of the sticky legend, set by `ToolLegend`; add it to pin something under the legend) |

Prefer the spacing and size tokens for new CSS. Spacing and size tokens are in px:
the root font is 15px (`--fs-base`), so `rem` would render them at 15/16 of the
scale. Some older page rules still use literal `rem` values; convert them to the
tokens (or px) when you touch those rules.

## Glass

Liquid glass (ADR 0022), at option C, "strong" (D-0050): clear, lit layers over one
static ambient field (`body::before`: violet top left, cyan top right, a fainter blue
bottom right, at `--aurora` 30%, radii scaled by `--aurora-spread` 1.4). Data never
sits on the field directly.

| Token                | Light                                   | Dark                            |
| -------------------- | --------------------------------------- | ------------------------------- |
| `--glass-1/2/3`      | white .48 / .44 / .64                   | dark surface .46 / .48 / .78    |
| `--glass-inset`      | white .35                               | white .07                       |
| `--glass-blur-1/2/3` | 8 / 12 / 6 px, 200% saturation          | 8 / 12 / 10 px, 200% saturation |
| `--glass-border`     | white .75 (the lit rim)                 | white .14                       |
| `--glass-edge`       | top and left specular lines, inner glow | the same, dimmer                |
| `--glass-pill`       | white .72                               | white .11                       |
| `--aurora`           | 30%                                     | 30%                             |

Overlays are denser than option C's mock-up (.50 / .64): a popover's short blur over
the solid ink production chip left secondary text at 3.4:1 (light) and 4.3:1 (dark) in
the browser, so `--glass-3` is .64 / .78. The glass is clear, so the text tokens are set
for its worst case (rule 9): light
`--muted` `#505865` and `--text-2` `#3D4554`, darker status and tool text; dark
`--muted` `#A0A7B5` and `--text-2` `#B8BFCC`.

A solid ink element larger than the overlay's blur (the production chip, a primary
button) leaves almost all of its ink under the text: QA measured about 96% under the
light popover (AFE-133 F3). Inside floating overlays, secondary and muted text therefore
use one darker (light) or lighter (dark) step, `--overlay-text-2` and `--overlay-muted`
(light `#343B48`, dark `#D0D5DD`), set on the overlay selectors. The two levels are one
colour there; size and weight carry the hierarchy, and body text stays `--text`. The
dark overlay fill is .78 because the white `--sheen` across the top of a dark overlay
also lifts the glass towards light text. A white `--glass-border` would vanish
on a solid card, so the solid fallbacks swap it for Ink's `--border` (no
`backdrop-filter`, reduced transparency) or `--border-strong` (more contrast).

| Tier      | Used for                                                                                        | Selectors in `styles.css`                                                                                   |
| --------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 1 chrome  | Sidebar, toolbars                                                                               | `.glass-1`, `.sidebar`                                                                                      |
| 2 panel   | Cards, tables, the timeline, the matrix, connect cards, journey lanes                           | `.glass-2`, `.card`, `.table-wrap`, `.events`, `.connect-card`                                              |
| 3 overlay | The sticky tool legend, dialogs, menus, popovers, the history side panel, toasts, the auth card | `.glass-3`, `.legend::before`, `.toast`, `.legend-pop`, `.gap-pop`, `.operation-dialog`, `.card.login-card` |
| inset     | Chips, legend pills, segmented controls and hover fills inside glass                            | `--glass-inset` (never text on inset over the bare field)                                                   |

- A page part takes a tier with the class (`className="env-scroll glass-2"`); never
  write `backdrop-filter` in page CSS (rule 16).
- Inside a panel, tables and lists join the panel (`.card .table-wrap` has no second
  blur). At most three blurred layers on a screen; never blur rows or cells.
- A list of panels (the cards on My changes, Activity's day panels) goes in a
  `.glass-set`: its `.glass-2` panels keep the fill, sheen, rim, edge and shadow but do
  not blur one by one. The ambient field is already soft, so it still shows through.
  **[enforced]**
- Sticky chrome that content scrolls under must stay readable over a solid production
  chip. The legend uses the overlay fill, blur and text (`--glass-3`,
  `--overlay-text-2`, `--overlay-muted`); so does the sidebar when it is the phone's top
  bar and menu; a sticky day heading is a solid `--surface` pill. **[enforced]**
- An element with a `backdrop-filter` is the backdrop root of everything inside it,
  so an overlay nested in blurred chrome cannot blur the page under it. Chrome that
  holds an overlay paints its glass on `::before` instead (the legend and its "Key"
  popover).
- Fallbacks: no `backdrop-filter` support, `prefers-reduced-transparency` and
  `prefers-contrast: more` turn the tiers into the solid surface, in both themes;
  the last two also switch the ambient field off. `forced-colors` paints them in
  system colours. The fallback is the Ink look with the new space.
- Status text inside a floating overlay (popover, menu, dialog) sits on its own solid
  tile, like the tool badges: the "Alert open" tag (`.alert-tag`, on `--bad-bg`) and
  the destructive button (`.btn-danger`, on `--surface`). On bare overlay glass a solid
  ink element underneath would pull a status colour to about 3:1. **[enforced]**
- Secondary and muted text inside a floating overlay use `--overlay-text-2` and
  `--overlay-muted` (set on `.glass-3`, `.legend`, `.toast`, `.legend-pop`, `.gap-pop`,
  `.operation-dialog`). **[enforced]**
- Under `prefers-contrast: more` the tiers are solid, so the blur is switched off too.
- Hover lift (2px and `--glass-shadow-lift`, `.connect-card`) is off under reduced
  motion.

## Typography

- **Geist** for all UI text. **Geist Mono** only for identifiers: commit
  SHAs, image references, event types (`deployment.created`), times in
  timelines, rule expressions. Never for prose or labels.
- Page title: `h1` (`--fs-xl`, weight 600, -0.025em), with no accent under it
  (ADR 0022 removed the title bar) and a one-line lede. Section title: `h2` (`--fs-lg`).
  Card title: `h2` (or a first-child `h3`) inside `.card`, shown at `--fs-lg`;
  later `h3`s in a card are subsections at `--fs-base`.
- Body text has no negative letter spacing; only headings are tightened.
  Identifiers are always mono, where `l`, `I` and `1` are distinct.
- Labels are muted and values are `--text` (`.kv`, `.field`); ledes use
  `--text-2`. There is no colour lighter than `--muted` for text.
- Never set a font size below `--fs-xs` (12px), and use the size tokens, not
  literal `rem`/`px` font sizes.
- Table headers: `--fs-xs`, medium, `--muted`, 44px tall; day headings: `--fs-sm`
  on a chrome-glass pill. Sentence case; no uppercase overlines.
- Numbers that line up (tables, times, counts): `font-variant-numeric:
tabular-nums` (already on `.table`, `.row-time`).
- Sentence case everywhere ("Add a connection", not "Add A Connection"); no
  `text-transform: uppercase`. **[enforced]**

## Layout and page anatomy

The app shell (`App.tsx`) is a left sidebar plus content. Below 900px the
sidebar becomes a top bar with a menu. Pages render inside `<main>`; do not
add your own header or nav.

Every page follows this structure:

```tsx
<div className="page">            {/* add "narrow" for forms and settings */}
  <div className="page-header">
    <div>
      <h1>Title</h1>
      <p className="lede">One sentence on what this page answers.</p>
    </div>
    <div className="toolbar">{/* page actions, e.g. Refresh */}</div>
  </div>
  <ToolLegend />                   {/* when the page colour-codes tools */}
  <GapBanners connections={…} />   {/* when the page shows observed data */}
  {/* filters (.filters), then content: .card, .table-wrap, .events, … */}
</div>
```

- `body::before` draws the ambient field behind the whole app. Do not put data on
  it without a glass panel.
- `.page` is `--content-w` (1200px) wide with 64/56/96px padding. Wide data pages may
  widen it with a page class (see `.page.env-page`, 1440px, and `.page.journey-page`).
- The header's right side holds the page's meta (for example "Updated 2 min ago ·
  5 services"), a compact status such as `<GapBanners compact>` (the "N gaps" pill
  that opens the gap panel as an overlay) and the page actions.
- Group content in `.card`s: glass panels, 28/32px padding, 32px apart. Start a
  section with `SectionHead` (title, optional count and hint, and the section's
  main action on the right). Two sections side by side: `.grid-2`.
- Back links sit above the `h1`: `<Link to="/events">← Events</Link>`.
- Pages shown before sign-in (sign-in, invitation, reset) use the auth card:
  `<div className="login"><section className="card login-card"><BrandMark />
  <h1>…</h1>…</section><p className="login-foot">…</p></div>`.

## Components

### React components (`components.tsx`, `icons.tsx`, `pages/environments-ui.tsx`)

Use these instead of re-creating their markup.

| Component                                                                    | Use for                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Loading`                                                                    | Any loading state (`role="status"`, spinner)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `ErrorBox`                                                                   | Any failed request; pass `onRetry` when retrying makes sense                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `Empty`                                                                      | Empty states; pass `icon={icons.x}` for first-run screens and `heading` for the title's level (`h2` right under the page's `h1`; it looks the same)                                                                                                                                                                                                                                                                                                                                                                                        |
| `KeyValue`                                                                   | Label/value details (`.kv`); never a bare `<dl>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GapBanners`                                                                 | Open observation gaps on any page that shows observed data; `compact` renders the "N gaps" header pill that opens the same panel as an overlay (Environments)                                                                                                                                                                                                                                                                                                                                                                              |
| `ToolBadge`                                                                  | Naming a source tool: logo tile plus name, in the tool's colour                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ToolLegend`                                                                 | The sticky legend under the page header wherever colour codes tools; pass `connections` (source and status) when the page has loaded them, or `sources` for the tools on screen, and `keys` for the page's own keys (shown with Afe's key behind the "Key" button). It counts only tools with an active connection ("none observing now" when there are none); others on screen show as `.lg-off` with the reason (AFE-119). Every tool shows: the tools wrap, and at 1200px and below they are one strip that fades on the side with more |
| `OutcomeBadge`, `HealthBadge`, `StatusBadge`, `MethodBadge`                  | Event outcome, connection health, connection status, observation method                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `StatusWord`, `StatusMark`                                                   | Any other status: solid shape plus word (`tone` ok, warn, bad, wait, idle, live)                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `ProvenancePill`                                                             | Whether Afe inferred a value (spectrum dot, "inferred", confidence) or a person set it ("set by …")                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `LiveIndicator`                                                              | "Afe is watching this happen now" (spectrum pulse)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `ConfidenceBadge`, `CertaintyBadge`, `KindBadge`, `GapFlagBadges`, `TimeAgo` | Placement confidence, kind, gap flags and relative times                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ScopeNotice`                                                                | Notice that a view is limited to the user's permissions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `SectionHead`                                                                | A section's title, optional count and hint, and its main action                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `OperationDialog` (`OperationDialog.tsx`)                                    | Operation review and confirmation in a native modal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `useToast` (`toast.tsx`)                                                     | Confirming an action the user just took (see [Patterns](#patterns))                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `icons.*`, `BrandMark`, `ToolMark`                                           | 16px Lucide line icons (`aria-hidden`), the Afe wordmark (spectrum dot) and tool logos (`tile` puts one on its brand tile; Afe's own mark is an `--ink` tile with the wordmark's "a" and a cool dot, D-0053)                                                                                                                                                                                                                                                                                                                               |
| `useAsync`, `useDocumentTitle`                                               | Data loading with abort; the tab title (`"Title · Afe"`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

### CSS classes (`styles.css`)

| Need                    | Class                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Buttons                 | `.btn` (secondary, default) · `.btn-primary` (one per view, the main action) · `.btn-ghost` (toolbar and row actions) · `.btn-danger` (destructive) · `.btn-icon` (round, needs `aria-label`) · `.btn-sm` (section and row actions) · `.btn-wide` (full width, auth card) · `.btn-link` (a button that reads as a link) |
| Button groups           | `.toolbar`, `.button-row` (`.actions` is an alias) · `.segmented` (toggle group; set `aria-pressed`)                                                                                                                                                                                                                    |
| Segmented               | `.seg` (one choice from a few: buttons with `aria-pressed`, an optional `.seg-n` count) · `.me-toggle` (a personal toggle with the person's `.avatar`: "Only mine", "Reviewed by me")                                                                                                                                   |
| Actions you cannot take | `.btn[aria-disabled="true"]` (dashed, keeps focus) inside `.action-off`, with the reason in `.why-not` linked by `aria-describedby` (a lock when not allowed, a clock when not available yet)                                                                                                                           |
| Forms                   | `.form` (vertical form) · `.field` (label + control) · `.check` (checkbox/radio + label) · `fieldset`/`legend` · `.joined` (select + input pair) · `.inline-form` (a creation form opened in place) · `.form-pair` (two fields side by side) · `.form-end` (right-aligned buttons)                                      |
| Filters                 | `.filters` (filter bar card) · `.chips` / `.chip` (active filters, removable)                                                                                                                                                                                                                                           |
| Containers              | `.card` · `.grid-2` · `.section-head` / `.section-title` / `.count` · `.table-wrap` + `.table` (`.num`, `.row-actions` cells) · `.kv` · `.json` (raw data)                                                                                                                                                              |
| Lists                   | `.events` / `.event-row` / `.row-link` (timeline rows) · `.entity-list` with `.entity-main` / `.entity-name` / `.entity-meta` / `.entity-order` / `.entity-actions` (named things) · `.inline-list` · `.plain` · `.conn-list`                                                                                           |
| Callouts                | `.callout` + `.callout-error` / `.callout-ok` / `.callout-gap` / `.callout-reconciled`                                                                                                                                                                                                                                  |
| Toasts                  | `.toasts` / `.toast` + `.toast-ok` / `.toast-info` / `.toast-error` (rendered by `ToastProvider`; do not write this markup by hand)                                                                                                                                                                                     |
| States                  | `.state` (inline status text) · `.spinner` (loading) · `.empty` (+ `.empty-icon`) · `.end` (end of list)                                                                                                                                                                                                                |
| Badges                  | `.badge` + a modifier from [Status language](#status-language)                                                                                                                                                                                                                                                          |
| Text                    | `.muted` · `.small` · `.lede` · `.mono-title` · `.hash` · `.sr-only`                                                                                                                                                                                                                                                    |
| Navigation cards        | `.connect-buttons` / `.connect-card`                                                                                                                                                                                                                                                                                    |
| Hand-offs               | `.next-<tool>` (sets `--t-next`): with `.t-<tool>` on the same element, a rail reads `linear-gradient(var(--t), var(--t-next, var(--t)))`, a brand-to-brand hand-off (ADR 0021 decision 5)                                                                                                                              |
| Tools                   | `.t-<tool>` (sets `--t*`) · `.tm` (logo tile) · `.tool-badge` · `.tool-mark` · `.legend` (sticky overlay glass) / `.lg` / `.lg-off` + `.lg-state` (not observing) / `.lg-sw` / `.legend-keys` (inside the "Key" overlay) / `.key-sp` / `.key-gap` · `.dim` (faded by the legend)                                        |
| Status shapes           | `.si` (solid disc) · `svg.tri` (solid warn triangle) · `.spin` (spectrum in-progress ring) · `.s-ok` / `.s-warn` / `.s-bad` / `.s-wait` / `.s-idle` / `.s-live` (set `--s`, `--s-text`)                                                                                                                                 |
| Afe                     | `.live` + `.pulse` · `.prov` + `.inf-dot` / `.prov-set` · `.avatar` (1.5px spectrum ring)                                                                                                                                                                                                                               |
| Glass                   | `.glass-1` / `.glass-2` / `.glass-3` / `.glass-set` (see [Glass](#glass)) · `.legend-key` + `.legend-pop` (the legend's "Key" disclosure) · `.gap-pill-wrap` / `.gap-pill` / `.gap-pop` (`GapBanners compact`)                                                                                                          |
| Shell                   | `.theme-switch` (System / Light / Dark, `aria-pressed`) in the sidebar account area                                                                                                                                                                                                                                     |

## Status language

Afe's core value is saying what is live and how sure it is. Use these
encodings, the same way on every page.

- **Status** (`StatusWord`, `StatusMark`): always a **solid shape plus a word**.
  A filled disc for ok (check), bad (cross), waiting (clock) and neutral states
  (minus); a filled triangle for warn; a spectrum ring for in progress, because
  in progress is live. Warn is gold, bad is crimson, so neither shares Argo CD's
  orange-red; tools never draw solid shapes.
- **Confidence** (`.badge.conf.conf-<level>`, or `ConfidenceBadge`): a four-bar
  meter on the status ramp plus the word. `certain` four green bars · `strong`
  three green · `probable` two warn · `weak` one bad · `ambiguous` a dashed meter ·
  `unknown` empty. Journey edges use the same `--conf-*` colours with solid,
  dashed or dotted lines.
- **Outcome** (`OutcomeBadge`), **Health** (`HealthBadge`), connection **status**
  (`StatusBadge`), drift **severity** and **status**: the status shape plus a word.
- **Tool** (`ToolBadge`, `.t-<source>`): the tool's real logo on its brand tile and
  its name in the tool's text colour. Tool colour appears only on a tool's marks,
  strokes, rails and tiles, never on status, buttons, navigation, page backgrounds
  or text other than the tool's own name. Every such page shows `ToolLegend`.
- **Afe's inferences** (`ProvenancePill`): a spectrum dot, "inferred" and the
  confidence meter; or a person icon and "set by _name_". A person's choice always
  wins over Afe's guess.
- **Live** (`LiveIndicator`, the in-progress ring): Afe's spectrum, never ok-green.
- **Observation gaps:** the loud form is `GapBanners`, one panel per page, at
  the top, with a warn edge and a faint yellow ring (no glow), or the compact
  "N gaps" pill in the page header. The per-item form is `.gap-badge`: a solid triangle and the word on a
  faint yellow tint, e.g. "possibly stale". Never hatch, stripe or fill whole
  rows or cells for a gap.
- **Late observation:** `.row-reconciliation` and `.row-backfill` mark rows with a
  neutral tint plus a note; `MethodBadge` names the method with an icon.
- **Alerts:** `.alert-badge` ("Alert open"), linking to where the full message
  is shown. Do not put long alert prose in tables.
- **Severity** (drift): high and critical are bad, medium is warn; low is neutral.
- **Focus and selection** belong to Afe: a 2px ink outline at a 2px offset plus a
  two-hue spectrum halo for focus; a spectrum border with a two-hue glow for a
  selected cell (`[aria-selected="true"]`, `[aria-pressed="true"]`). A journey
  highlight in the timeline is a filter, shown with an ink rule.
- **Environments** are the org's: one look for all, no hue per environment, no
  built-in dev/staging/prod styling or labels. Only production-like (`.pl`) may
  differ (`EnvironmentChip`).

Accents for emphasis on a row or card are a **2px** inset rule
(`box-shadow: inset 2px 0 0 var(--…)`), never thicker borders.

The `.operation-dialog` class styles `OperationDialog` with theme tokens.
User deletion names the selected account, states the actual cleanup and retention
effects, and keeps errors in the dialog for retry. Cancel receives initial focus;
Escape and cancellation are blocked during submission.

## Patterns

- **Loading → error → empty → data.** Every data view handles all four, with
  `Loading`, `ErrorBox`, `Empty` and then the content.
- **Refreshing resource data** retains valid content with a neutral loading indicator.
  Treat changed resource dependencies as unresolved immediately; never render old
  data under a new selection. Operation controls stay blocked while resource state
  or capabilities are unresolved. See [loading-state behavior](loading-states.md).
- **Empty states** say what the view will show and the next step, with a link
  or button to it. First-run screens (no connections yet) pass an `icon`.
  Filtered-to-nothing states suggest widening the filters.
- **Tool account not linked yet** (AFE-118) is an expected state, not an error:
  tool pages render a failed first load with `ToolPageError`
  (`pages/tool-link.tsx`), which shows an `Empty` with a link to Profile for a
  `403` whose `reason` is `tool_not_linked` or `named_user_required`, and
  `ErrorBox` for anything else, including real permission errors.
- **Tables** go in `.table-wrap`. Headers are short nouns. Row actions are
  `.btn-ghost` buttons or links at the end of the row; destructive actions ask
  for confirmation.
- **Creating things** (AFE-85): a section's "Add …" button (`.btn.btn-sm` with
  `icons.plus`, `aria-expanded`) opens an `.inline-form` in place with Cancel and
  a primary Save. Never hide a creation form behind an arrow (`<details>`).
  `<details>` is for optional reading (raw data, legends) and renders as a
  labelled chevron toggle.
- **Lists of named things** (AFE-83) use `.entity-list`: the name in `strong`,
  the identifier in `code`, metadata in `.entity-meta`, and icon-only
  `.btn-ghost.btn-icon.btn-sm` actions in `.entity-actions`, each with an
  `aria-label` and a matching `title`.
  The Users list uses a full-row selection button (`.users-row` in `Users.css`),
  with a wrapping name and optional email, an aligned neutral status badge and
  a manage icon. `aria-pressed` exposes selection; selection tokens and the
  global focus ring distinguish selected and keyboard-focused rows.
  The permissions editor sits beside the list on wide screens and below it on
  smaller screens (`.users-workspace`). A sticky identity header carries the same
  selection rule and a "Change user" link; selecting a user focuses that heading.
  User search matches usernames (the current display identity) and email addresses
  without regard to case; results are paged by ten. Filtering or paging does not
  change the selected user. After user selection, a labelled Tool button opens a
  searchable popover of the tools returned by the permissions API. Only the
  selected tool's editor is displayed. Tool sections show the saved access mode,
  label unsaved changes, and name the user beside Save and in permission feedback.
  User and tool selection are disabled during a save. Changing either selection
  remounts the editor and discards unsaved drafts; saved policies remain available
  when returning to a tool. The picker focuses search on opening, supports Tab and
  Enter for choices, and closes on Escape, outside click or focus leaving it.
- **Pickers** with many options (the GitHub repository picker) are a labelled
  button that opens a search popover (`role="dialog"`), closed by Escape or a
  click outside, returning focus to the button.
  The workflow ref picker uses the same popover: it displays the selected ref
  when closed and opens with empty, focused search. Branches and tags are merged
  across pages, deduplicated and sorted alphabetically. Escape, outside click or
  focus leaving dismisses without changing selection. Tab and Enter select an
  option; entering an explicit ref or SHA also works. Loading a selected ref
  remains explicit before dispatch so its input schema matches the dispatch ref.
  `.gh-ref-picker` keeps the menu within the viewport and allows it to extend
  beyond the workflow list without clipping.
- **Row actions that repeat on every row** of a long list are shown on hover
  and focus only (see `.event-row.has-action`); touch screens always show them.
- **Identifiers**: short SHA (7 characters) in `<code>`, full value in `title`.
  Times: absolute in `title` / `dateTime`, relative in the text (`TimeAgo`).
- **Tool operation confirmations** use `OperationDialog`, mounted only while reviewing
  an operation. This applies to GitHub Actions (including recovery), connection
  disconnects for every tool, and future integrations. Supply an operation-specific
  `title` and `confirmLabel`, a `description` naming the target and consequences,
  optional input controls or a summary as children, and `onConfirm` / `onCancel`.
  Preparation, validation and execution errors stay inside the dialog (`error`);
  use `busy`, `pendingLabel` and `confirmDisabled` while preparing or submitting.
  Keep the caller's synchronous submission guard and existing authorization,
  version checks and request IDs. Only the explicit confirmation button executes;
  do not submit on Enter in an input. Cancel, Escape and backdrop clicks dismiss
  idle dialogs without executing. During a request, dismissal is held until the
  result is known. Native modal behavior contains focus and makes the page inert;
  initial focus is Cancel, and closing restores the trigger with `preventScroll`.
  The dialog overlays the current selection without scrolling to a separate panel
  or shifting the list. Do not replace editing workspaces with modals; show their
  submitted inputs when confirming the resulting operation.
- **Destructive actions** use `.btn-danger` and confirm first.
- **Confirmations are toasts, state is a callout.** After an action succeeds
  ("Saved", "Invitation queued", "disconnected"), call `useToast()` instead of
  rendering a banner on the page: `toast("Saved.")`, or
  `toast({ message, action: { label, to } })` for a next step. Toasts sit at the
  bottom right, leave after a few seconds (they wait while hovered or focused)
  and carry an icon and a screen-reader word as well as the colour rule. Errors
  from a form or a page load stay in an `ErrorBox` next to what failed; use
  `kind: "error"` only for a failure with no place on the page. Anything the user
  must read again later (a one-time credential, observation gaps, a read-only
  check) stays a callout.
- **Forms**: labels above controls (`.field`), one primary button, errors in an
  `ErrorBox` or `.callout-error` with `role="alert"` next to the form.
- **Accessibility**: real `<button>`/`<a>` elements, labelled controls, visible
  focus (provided globally; never remove outlines), `aria-current="page"` on
  the active nav link, `aria-hidden` on decorative icons, `aria-label` on
  icon-only buttons.

- **My changes** (AFE-103, `pages/MyChanges.tsx`): one glass panel (`.glass-2`) per
  pull request or commit: what it is, where it has reached, what you can do. Where it has reached is
  a headline (status shape plus one sentence: where it is live, what it waits on and
  on whom, since when) and a **track**: Checks, then each of the org's environments
  in the org's order (ADR 0019), each a stop with a status shape, the
  `EnvironmentChip` and a short note. The rail into a stop is drawn in the brand
  colour of the tool that did that step and fades from the previous tool's colour at
  a hand-off (`.t-<tool>` plus `.next-<tool>`); unreached rails are a dashed hairline.
  Environment names are always whole: no stop is narrower than its name, notes wrap
  between words only, and a track that does not fit wraps to another line. With more
  than four environments, or a long name, every card puts the track under the change
  at full width. The track turns vertical on a phone. The first change that needs you
  is the screen's one attention item (a static warn edge and faint ring, as on the
  observation-gap panel; no glow or motion, ADR 0022). Actions show whether the
  person may take them before any click. "Shipped" is the server's word
  (`reach.shipped`), never worked out in the client.
- **Activity** (AFE-104, `pages/Activity.tsx`): one feed on a spine, each day a glass
  panel (`.glass-2`) under its day heading. Each row's logo
  node is ringed in its tool's colour; a running row keeps a tool-coloured glow.
  Rolled-up rows say "N updates", deployments list the changes they carried, and
  drift and observation gaps sit inline with a faint warn tint and a dashed warn
  node. Filters: kind presets (`.seg`), "Only mine" (`.me-toggle`), tool chips
  edged in each tool's own colour (all on by default; one turned off is dashed and
  muted, and the feed filters to the rest),
  environment, outcome and actor. Everything is in the URL with the API's names.
- **Tools for a managed person** (AFE-103): the connections list is for
  administrators, so on My changes and Activity a managed person's legend and tool
  chips come from `observedTools` in `GET /api/me` (`legendTools` in
  `pages/m3-ui.tsx`). A tool Afe does not observe now reads "not observing". When the
  field is missing the tools are unknown, and neither is shown.

## Adding to the system

When nothing existing fits:

1. **New colour or size:** add a token to `styles.css` with a value in both
   the light and the dark block, named by role (`--warn-border`), not by colour.
   The contrast check must still pass.
2. **New reusable class:** add it to `styles.css` under the matching section,
   built from tokens, and list it in [Components](#components) in this file in
   the same PR.
3. **Page-specific styling:** a page stylesheet next to the page
   (`pages/Foo.css`, imported by the page), tokens only, classes prefixed with
   the page (`.foo-…`).
4. **Semantic hook class** (used by tests or as a modifier family, never
   styled): add it to `SEMANTIC_HOOKS` in `design-system.test.ts` with a
   one-line reason.
5. **A new tool:** its logo in `TOOL_PATHS`, `--<tool>`, `--<tool>-text` and
   `--<tool>-tile` in light and both dark blocks (chosen by the rule in ADR 0021
   decision 1), a `.t-<tool>` class, and its label in `toolLabel`.
6. **A new use of the spectrum:** only for one of its five jobs, and only by adding
   the selector to `SPECTRUM_SELECTORS` with a note in ADR 0021. A new job needs a
   new decision.
7. **A change to the direction itself** (palette, typeface, navigation model)
   needs a new ADR that supersedes the relevant part of ADR 0021.

## UI change checklist

Before opening a PR that touches `apps/web`:

- [ ] Uses existing components and classes; anything new is added per [Adding to the system](#adding-to-the-system)
- [ ] Loading, error and empty states handled
- [ ] Checked in light and dark (switch with the theme control), at desktop width and at 390px; screenshots in the PR
- [ ] Keyboard: everything reachable with Tab, focus visible, icon buttons labelled
- [ ] `pnpm lint && pnpm typecheck && pnpm test` pass (includes the design-system check)

The Vercel delivery workspace uses the existing section, entity-list, inline-form,
KeyValue and OperationDialog patterns. Scope and preparation are refreshed before
a consequential operation; the dialog shows project/build/parameters and retains
the request UUID after an ambiguous network response.

## ArgoCD workspace

The ArgoCD workspace uses existing fields, checkboxes, tables, entity lists and
`OperationDialog` for preparation, explicit consent, confirmation and recovery.
Action capabilities include a source permission/state explanation. A retained
callout names acceptance or uncertainty; it never implies deployment completion.
