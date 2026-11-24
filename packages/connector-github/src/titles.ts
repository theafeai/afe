/**
 * Display titles (AFE-103): the pull request title and the first line of a
 * commit message, kept in `events.data` so a person who can read the
 * repository sees what their change is about (docs/security/data-inventory.md).
 *
 * Titles are attacker-controllable text. `displayTitle` keeps:
 * - the first line only (commit bodies and trailers such as `Signed-off-by`
 *   or `Co-authored-by`, which carry email addresses, are never kept; a first
 *   line that is itself a trailer is dropped);
 * - at most 200 characters, counted in code points;
 * - no control, bidi-override or zero-width characters.
 * The result is plain text: render it as inert text, never as HTML or
 * Markdown, and treat it as untrusted input in agent output.
 */

/** Most code points a stored title keeps. */
export const MAX_TITLE_LENGTH = 200;

/** Line breaks, including Unicode line and paragraph separators and NEL. */
const LINE_BREAK = /[\r\n\u0085\u2028\u2029]/;
/**
 * C0 and C1 controls (tab included), bidi embeddings, overrides, isolates and
 * marks, zero-width characters, word joiner, invisible operators, soft hyphen,
 * and the byte order mark.
 */
const STRIP =
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]/g;
/** A git trailer line (`Token: value`), e.g. `Signed-off-by: A <a@example.com>`. */
const TRAILER = /^[A-Za-z][A-Za-z0-9-]*-by:\s|^[A-Za-z][A-Za-z0-9-]*:\s.*<[^<>\s]+@[^<>\s]+>\s*$/;

/** The display title of a PR title or commit message, or null when nothing displayable remains. */
export function displayTitle(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  // Bound the work on huge messages before splitting.
  const first = value.slice(0, 4096).split(LINE_BREAK, 1)[0] ?? "";
  // Whitespace (tabs included) becomes one space before invisible characters go.
  const clean = first.replace(/\s+/g, " ").replace(STRIP, "").replace(/ {2,}/g, " ").trim();
  if (!clean || TRAILER.test(clean)) return null;
  const points = Array.from(clean);
  return points.length > MAX_TITLE_LENGTH
    ? points.slice(0, MAX_TITLE_LENGTH).join("").trimEnd()
    : clean;
}
