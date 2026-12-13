# ADR 0022: Spectrum, calm: liquid glass and space

- Status: **Proposed — pending CEO approval (P-0032)**
- Date: 2026-12-13
- Proposed by: design and frontend, for AFE-133, from the product owner's direction
  (company decisions D-0043 and D-0044)
- Supersedes, once accepted: parts of [ADR 0021](0021-spectrum-design-language.md) and
  one rule of [ADR 0015](0015-ink-design-language.md), listed exactly under "What this
  supersedes". Everything else in ADRs 0009, 0012, 0013, 0015 and 0021 stands.

## Context

Spectrum (ADR 0021) gave Afe colour with jobs: tool brand colours, status hues and
Afe's own four-hue gradient. In use it read as overdone ("too punky"): a hot magenta
end, a moving gradient bar under every page title, a gradient wash on the active nav
item, a four-blob aurora and several glows. Screens also felt loaded: dense rows,
cells with four or five lines, banners stacked above the data.

The product owner asked for three things together, in the app and on the website:
a calmer gradient that still reads as modern, a liquid-glass surface language in the
spirit of Apple's (translucent, blurred, light-catching layers), and more space. They
chose, from the AFE-133 spec, gradient option B, subtle glass in the app (medium only
in the website hero), two-line Environments matrix cells, and keeping Environments as
the landing page.

## Decision

1. **A calmer spectrum.** `--sp-1..4` become `#B46CF2` (soft orchid), `#7C6CF6`,
   `#4F8CF7`, `#44C2E0`. `--spectrum` is three cool stops,
   `linear-gradient(115deg, --sp-2, --sp-3 55%, --sp-4)`, with no magenta. The full
   four-stop iris is a separate token, `--spectrum-mark`, used only by the Afe mark
   (the wordmark dot and the Afe tile). The alpha knobs drop: `--glow-a` 16% / 24%,
   `--aurora` 6% / 11% (light / dark).
2. **Where the gradient appears (complete list).** The Afe mark; the active
   navigation item, as a static 2px × 16px rail inside a glass pill; selection, as a
   1.5px ring (selected cell, avatar, selected person); live (`.pulse`, `.spin`);
   hand-offs between tools (journey and hero lines); Afe's own objects on the website
   (1px hairline). Plus the ambient field (decision 4). Nothing else.
3. **Nothing in the spectrum moves** except the live indicators. The `drift`
   keyframes, the page-title accent bar and the active-nav wash are removed. Glows
   remain only for the focus halo (a soft `--sp-3` ring outside the unchanged ink
   outline), a live pulse or running node, and the website hero's Afe tile.
4. **The ambient field.** One fixed field behind the app (`body::before`) and the
   website hero: two very soft lights, violet top left and cyan top right, plus a
   fainter blue bottom right, at `--aurora`. It replaces the page aurora. Data never
   sits on it directly.
5. **Liquid glass, three tiers.** Chrome (`--glass-1`: sidebar, legend, toolbars),
   panels (`--glass-2`: cards, tables, the matrix, the timeline) and overlays
   (`--glass-3`: dialogs, menus, popovers, side panels, toasts), plus `--glass-inset`
   for chips inside glass. Each is a translucent fill (light .72 / .76 / .88 white,
   dark .68 / .72 / .86 of the dark surface), a backdrop blur with saturation
   (`--glass-blur-*`), a hairline (`--glass-border`), a specular top edge
   (`--glass-edge`, `--sheen`) and a layered shadow. No refraction or distortion. At
   most three blurred layers per screen; never blur rows or cells.
6. **Glass always has a solid fallback.** Without `backdrop-filter`, with
   `prefers-reduced-transparency` or `prefers-contrast: more`, the tiers become the
   solid surface in both themes (each fallback matches the dark blocks' specificity),
   and the last two switch the ambient field off; `forced-colors` paints them in
   system colours. Text contrast is
   checked against every tier composited over the field and over a "busy" backdrop;
   fills never drop below .72 (light) / .68 (dark), and `--muted` darkens to `#5F6878`
   in light so the worst case passes.
7. **More space.** `--space-8` 64px and `--space-9` 96px; `--control-h` 40px;
   `--radius-sm/--radius/--radius-lg` 10/14/20px and `--radius-xl` 28px; `--row-h`
   52px; `--sidebar-w` 264px; `--content-w` 1200px. Space and size tokens are px, so
   they render at these values on the 15px root. Pages pad 64/56/96px, panels sit
   32px apart, the legend is one line with the screen's keys behind a "Key"
   disclosure.
8. **Environments, two-line cells.** Line 1: what is live (mono) and one certainty
   badge, never wrapped. Line 2: a solid warn triangle when the cell has a flag
   (evidence in a gap, possibly stale, targets differ; the words in its tooltip, for
   screen readers and in the panel), since when in the short form ("3 h"), the
   placement kind only when it is not a plain deploy (it gives way first when space
   is short), and the source tool's name in its text colour, never cut off ("Actions"
   for GitHub Actions, as in the mock-up), with the tool's brand stroke as a 3px rail
   on the cell. Target, content age and
   evidence go to the history side panel, the hover title and screen readers. Gap
   banners collapse into one "N gaps" pill in the page header that opens the panel as
   an overlay; freshness moves to the header's right side and into "How to read
   this". Environments stays the landing page.

## What this supersedes

- **ADR 0015, "a card is a section under a hairline, not a box":** reversed. Cards
  are glass panels. Ink's calm neutral base, ink buttons, ink links and ink focus
  outline stay.
- **ADR 0021 decision 5 (the spectrum's jobs):** the jobs stay; their forms change as
  in decisions 1–3. The title accent is dropped from job 1, and the four-stop gradient
  is limited to the mark.
- **ADR 0021 decision 5.1 (page aurora, title accent, active-nav wash):** replaced by
  the ambient field and the static rail.
- **ADR 0021 decision 6 (focus halo):** the side-offset violet and cyan blooms become
  one soft ring; the ink outline is unchanged.
- **ADR 0021 decision 7 (the gap panel's glow):** the glow goes; the warn edge and a
  faint ring stay.
- **ADR 0021 website addendum:** E2 (access granted through Afe) becomes a 1px
  spectrum hairline with no glow; E3 becomes one ambient field, in the hero only (the
  closing call to action loses its aurora). The site may raise the glass to "medium"
  in the hero only, through a site-only override scoped to `.hero`, with contrast
  re-checked there.

ADR 0013 (tool colour coding) is unchanged; the per-cell tool rail is within ADR
0021's stroke rules (stroke ≥ 3:1, legend visible). Brand colour coding (company
decisions D-0010 and D-0014) is unchanged.

## Consequences

- `apps/web/src/design-system.test.ts` enforces the new rules: the updated spectrum
  allow-list (`body::before` and `.afe-tile` in, the title accent out), glass contrast
  composites, blur only through `--glass-blur-*` with every fallback in place, and no
  animation of the spectrum outside `.pulse` and `.spin`.
- `docs/design-system.md` documents the tiers, the space scale and the patterns.
- The website regenerates its tokens from the app's `styles.css` (company decision
  D-0038), so both move together; its own checks add the glass contrast check and the
  "no drift" check.
- Backdrop blur costs GPU time on large surfaces. Limiting it to containers, three
  layers at most, and switching it off for reduced transparency keeps it affordable;
  QA should watch scrolling on long tables on low-end machines.
- `prefers-reduced-transparency` ships in Chromium and Safari; Firefox users get the
  glass with its contrast guarantees.
