/**
 * The repair a grid read needs when it misses a glyph it is looking at: predict the cell the floor's
 * atlas learned, refine over half a cell.
 *
 * The fixture is the 2026-11-03 第四区 frame: it parses, the door is drawn at (956,155) on cell (13,26),
 * and the chevron sits at (744.6,229.8) for cell (7,24) — so the prediction lands ~5 px from the glyph,
 * which is exactly the error the grid's seeds cannot absorb (the template's peak is 2–3 px wide: 0.968
 * on the glyph, 0.000 three pixels away — measured 2026-11-18).
 */
import { readFile } from 'node:fs/promises';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import type { Frame, MapIcon } from '../src/contracts.ts';
import { MapPerceiver, repairMissingGlyphs } from '../src/perception/map.ts';
import { MapAtlas } from '../src/perception/map-atlas.ts';

const FRAME = '../testdata/nav-2026-11-03-stairdoor-pill/pill-below-cell.jpg';

async function liveFrame(path: string): Promise<Frame & { readonly image: { data: Uint8Array; width: number; height: number } }> {
  const bytes = await readFile(new URL(path, import.meta.url));
  const decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
  const image = { data: new Uint8Array(decoded.data), width: decoded.width, height: decoded.height };
  return { atMs: 1_000, width: decoded.width, height: decoded.height, toRgba: async () => image, image };
}

describe('a glyph the grid missed', () => {
  it('puts the door back from the cell the floor taught, and lands on the glyph', async () => {
    const frame = await liveFrame(FRAME);
    const observation = await new MapPerceiver().observe(frame);
    if (observation.screen !== 'dungeonmap') throw new Error('the fixture must parse');
    const { map } = observation;
    const chevron = map.anchor;
    expect(chevron).not.toBeNull();

    // The atlas knows this floor's door cell (it learned it from an anchored read); the grid now misses
    // the door, so the frame's blobs carry everything else.
    const atlas = new MapAtlas();
    atlas.learn(map.titleKey, map.icons);
    const withoutDoor = map.icons.filter((icon) => icon.kind !== 'stair-door');

    const repaired = repairMissingGlyphs(
      frame.image.data, frame.image.width, map.titleKey, withoutDoor,
      { x: chevron!.at.x, y: chevron!.at.y }, map.player, atlas,
    );

    expect(repaired.map((blob) => blob.kind)).toEqual(['stair-door']);
    const door = map.icons.find((icon) => icon.kind === 'stair-door')!;
    expect(Math.abs(repaired[0]!.screen.x - door.screen.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(repaired[0]!.screen.y - door.screen.y)).toBeLessThanOrEqual(2);
  });

  it('answers nothing for a floor the atlas never learned', async () => {
    const frame = await liveFrame(FRAME);
    const observation = await new MapPerceiver().observe(frame);
    if (observation.screen !== 'dungeonmap') throw new Error('the fixture must parse');
    const { map } = observation;
    const chevron = map.anchor!;

    const repaired = repairMissingGlyphs(
      frame.image.data, frame.image.width, 'a-floor-nobody-read', [],
      { x: chevron.at.x, y: chevron.at.y }, map.player, new MapAtlas(),
    );

    expect(repaired).toEqual([]);
  });

  it('answers nothing when the learned cell does not hold the glyph', async () => {
    const frame = await liveFrame(FRAME);
    const observation = await new MapPerceiver().observe(frame);
    if (observation.screen !== 'dungeonmap') throw new Error('the fixture must parse');
    const { map } = observation;
    const chevron = map.anchor!;
    // A cell on the empty right-hand side of the floor: no door is drawn there.
    const wrong: MapIcon = { kind: 'stair-door', screen: { x: 0, y: 0 }, at: { x: 20, y: 20 } };
    const atlas = new MapAtlas();
    atlas.learn(map.titleKey, [wrong, ...map.icons.filter((icon) => icon.kind !== 'stair-door')]);

    const repaired = repairMissingGlyphs(
      frame.image.data, frame.image.width, map.titleKey, [],
      { x: chevron.at.x, y: chevron.at.y }, map.player, atlas,
    );

    expect(repaired).toEqual([]);
  });

  it('answers nothing without a chevron: the cell cannot be put on pixels', async () => {
    const frame = await liveFrame(FRAME);
    const observation = await new MapPerceiver().observe(frame);
    if (observation.screen !== 'dungeonmap') throw new Error('the fixture must parse');
    const { map } = observation;
    const atlas = new MapAtlas();
    atlas.learn(map.titleKey, map.icons);

    const repaired = repairMissingGlyphs(
      frame.image.data, frame.image.width, map.titleKey, [], null, map.player, atlas,
    );

    expect(repaired).toEqual([]);
  });
});
