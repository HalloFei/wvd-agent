/**
 * A remembered target is a vector from the frame's anchor, not a screen pixel (operator rule
 * 2026-11-16: "recalculation of pixel coordinates based on current position").
 *
 * The map canvas is static and scrolls with the party, so the glyph and the anchor move together: the
 * offset is the one value that still names the same glyph on the next frame. The failure this pins
 * happened live on 2026-11-16 — the exit fallback re-used a remembered pixel after the party walked two
 * cells, the pixel landed on a harken instead, and twelve walks tapped a glyph that is not a tile.
 */
import { describe, expect, it } from 'vitest';
import type { MapAnchor } from '../src/contracts.ts';
import { offsetOf, resolveOffset } from '../src/policy/map-offset.ts';

const chevron = (at: { x: number; y: number }): MapAnchor => ({ at, cell: { x: 0, y: 0 }, kind: 'chevron' });

describe('map offsets', () => {
  it('names a glyph from its frame and puts it back on the same frame', () => {
    const anchor = chevron({ x: 744, y: 230 });
    const door = { x: 960, y: 158 };

    const offset = offsetOf(anchor, door);
    expect(offset).toEqual({ dx: 216, dy: -72 });
    expect(resolveOffset(anchor, offset!)).toEqual(door);
  });

  it('still names the same glyph after the canvas scrolled with the party', () => {
    // The party walked two cells west: the chevron and every glyph on the canvas moved together.
    const before = chevron({ x: 744, y: 230 });
    const offset = offsetOf(before, { x: 960, y: 158 })!;
    const after = chevron({ x: 672, y: 230 });

    expect(resolveOffset(after, offset)).toEqual({ x: 888, y: 158 });
    // The stale pixel is not the door on this frame — which is exactly how a walk ends up tapping a
    // neighbouring glyph when it re-uses the pixel instead of the offset.
    expect(resolveOffset(after, offset)).not.toEqual({ x: 960, y: 158 });
  });

  it('remembers and resolves nothing on a frame with no anchor', () => {
    expect(offsetOf(null, { x: 10, y: 10 })).toBeNull();
    expect(resolveOffset(null, { dx: 1, dy: 1 })).toBeNull();
  });
});
