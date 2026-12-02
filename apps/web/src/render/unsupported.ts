import type { Timeline } from "@veyso/core";

/**
 * What this timeline uses that the web renderer cannot draw.
 *
 * **Nothing, currently** — and the list being empty is the point of keeping
 * the function rather than a reason to delete it.
 *
 * Everything that was on it failed the same way: silently. The effect simply
 * did not appear, the export finished, and the file was quietly wrong. That is
 * worse than a refusal, which is why the check exists at all and why it runs
 * before the render rather than after.
 *
 * Three things were on it and each was fixed rather than refused, because a
 * refusal sends the whole project to a worker and that is a paid export:
 *
 * - **Blur** was `backdrop-filter`, which the exporter has no equivalent for.
 *   It is a clipped, blurred second copy of the footage now — `filter`, which
 *   is `ctx.filter` and native to Canvas.
 * - **Dimming** was a 9999px `box-shadow` spread. The exporter parses a
 *   shadow's offset, offset and blur and never reads the fourth value, so the
 *   spread was discarded and the darkening did not appear. It is
 *   `clip-path: path(evenodd, …)` now — `ctx.clip(path2d, fillRule)`.
 * - **Backgrounds** used radial gradients and repeats, which are dropped: only
 *   `linear-gradient` is parsed. They are SVG now, which the exporter hands to
 *   Chrome rather than re-implementing.
 *
 * The rule for adding to this list: only when a feature cannot be drawn *and*
 * cannot be rewritten as something that can. Reach for the rewrite first —
 * refusing costs somebody a free export every time they use the feature.
 */
export function webRenderUnsupportedFeatures(timeline: Timeline): string[] {
  // `timeline` is kept in the signature deliberately. Every entry this has
  // ever held came from `sections.body.focus` or a section's background, and
  // the next one will too; a parameterless function would be re-plumbed the
  // day somebody needs it.
  void timeline;

  return [];
}
