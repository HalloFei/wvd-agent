/**
 * A glyph's place, remembered the way the map actually behaves: **relative to the frame's anchor**.
 *
 * The map canvas is static and scrolls with the party, so a glyph's absolute screen pixel is only true
 * for the frame it was read on. What does not change is the vector from the anchor (the party's chevron,
 * or a floor-fixed glyph) to the glyph: move the party two cells and both move by the same 72 px, so
 * the vector still names the same glyph.
 *
 * This is the rule a remembered target follows (operator, 2026-11-16: "recalculation of pixel
 * coordinates based on current position"). It replaces two wrong answers that were tried first: reusing
 * a stale pixel (the walk then taps where the glyph used to be) and re-finding "the nearest glyph
 * within a radius" (a stale pixel two cells off snapped onto a *different* glyph — the 2026-11-16 run
 * tapped a harken for a 楼梯-門 twelve times because the radius was two cells wide).
 *
 * No cell is involved: the offset is pixels, the anchor is pixels, and the answer is pixels.
 */
import type { MapAnchor, Point } from '../contracts.ts';

/** The vector from a frame's anchor to a glyph, in the frame's own pixels. */
export interface GlyphOffset {
  readonly dx: number;
  readonly dy: number;
}

/** The offset that names `target` from this frame's anchor, or null when the frame has none. */
export function offsetOf(anchor: MapAnchor | null, target: Point): GlyphOffset | null {
  if (anchor === null) return null;
  return { dx: target.x - anchor.at.x, dy: target.y - anchor.at.y };
}

/** The point that offset names on a frame with this anchor, or null when the frame has none. */
export function resolveOffset(anchor: MapAnchor | null, offset: GlyphOffset): Point | null {
  if (anchor === null) return null;
  return { x: Math.round(anchor.at.x + offset.dx), y: Math.round(anchor.at.y + offset.dy) };
}
