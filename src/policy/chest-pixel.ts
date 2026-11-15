/**
 * A chest's identity is its **pixel** (operator rule 2026-11-15): the farm captures the map,
 * template-matches the chests, identifies each chest's pixel, and clicks that pixel. No cell or grid
 * coordinate is part of that path.
 *
 * The pixel is an identity handle, not a tap point reused blind. The map's canvas scrolls (measured
 * 112 px / 3.1 cells between two reads on 2026-11-06), so the same chest is drawn at a different pixel
 * on the next frame. Two observations name the same chest when their glyph pixels are within
 * `SAME_CHEST_PX` of each other — that is what lets the route's skip list and the loop's failure book
 * agree across reads without either of them holding a cell.
 */
import type { Point } from '../contracts.ts';

/**
 * How close two glyph pixels are "the same chest", px. The chests this route skips are 20–24 px
 * glyphs drawn on a 36 px lattice; a re-read of the same chest lands within a few pixels of the last
 * one, while two different chests are at least a lattice step (36 px) apart. 24 px separates the two
 * without a cell.
 */
export const SAME_CHEST_PX = 24;

/** Is `b` the chest `a` named? Pixel distance, never a grid coordinate. */
export function sameChestAt(a: Point, b: Point): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= SAME_CHEST_PX;
}
