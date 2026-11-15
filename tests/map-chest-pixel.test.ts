/**
 * The operator's pipeline, end to end on committed frames (rule 2026-11-15): **capture the map →
 * template-match the chests → identify each chest's pixel → click that pixel.** No cell or grid
 * coordinate is part of the path, so the route's whole decree is the glyph's screen point.
 *
 * The frames:
 * - the 99-cycle run's stall frame (2026-11-15), whose chevron a 自動移動 pill covers: the read is
 *   still the map, publishes `anchor: null` and every icon's cell null, and draws its glyphs. It
 *   carries no chest — the floor's chests were off screen — so its half of the claim is the shape of
 *   the read: no anchor, no cells, glyphs still drawn.
 * - the FFXI farm frame (2026-11-10 04:2x), whose chest glyph is the pixel this test follows.
 */
import { readFile } from 'node:fs/promises';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import type { Frame, Observation, Point, RouteState } from '../src/contracts.ts';
import { labelIcons, MapPerceiver, readMap } from '../src/perception/map.ts';
import { nextIntent } from '../src/policy/route.ts';

async function jpegFrame(relative: string): Promise<Frame> {
  const bytes = await readFile(new URL('../testdata/' + relative, import.meta.url));
  const image = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
  return {
    atMs: 0,
    width: image.width,
    height: image.height,
    toRgba: async () => ({ data: image.data, width: image.width, height: image.height }),
  };
}

/** The stall frame: 第四区-城内2F深处-, the pill up, no chevron anywhere in the panel. */
const STALL = 'screens/2026-11-15-map-no-chevron/map.jpg';
/** The FFXI farm frame: one chest glyph, drawn at (831,629). */
const FARM = 'screens/2026-11-10-farm-map-042/map.jpg';

/** The route's state on one map read; the walk is the only thing under test. */
function state(observation: Observation, unreachable: Point[] = []): RouteState {
  return { observation, mode: 'unknown', willpower: [80], chestsRemaining: 1, unreachable };
}

describe('a chest is a pixel, not a cell (operator rule 2026-11-15)', () => {
  it('matches the farm frame\'s chest and the route picks exactly that glyph pixel', async () => {
    const observation = await new MapPerceiver().observe(await jpegFrame(FARM));
    expect(observation.screen).toBe('dungeonmap');
    if (observation.screen !== 'dungeonmap') return;

    const chests = observation.map.icons.filter((icon) => icon.kind === 'chest');
    expect(chests).toHaveLength(1);
    const chest = chests[0]!;
    // The template-matched glyph, at the pixel the frame draws it on.
    expect(chest.screen).toEqual({ x: 831, y: 629 });
    // Two different spaces: the cell the anchor maths placed it at is not the pixel a tap uses.
    expect(chest.at).toEqual({ x: 11, y: 4 });
    expect(chest.screen).not.toEqual(chest.at);

    // The policy's whole decree is that screen point — no cell enters it.
    expect(nextIntent(state(observation))).toEqual({ kind: 'move', target: { x: 831, y: 629 } });
  });

  it('picks the same pixel on a read with no anchor and no cell at all', async () => {
    // The stall frame is the committed evidence that such a read exists: the chevron a pill covers
    // leaves the map read with `anchor: null` and every icon's cell null, and the glyphs are still
    // drawn. It draws no chest, so the chest comes from the farm frame and is published the same way.
    const stall = await new MapPerceiver().observe(await jpegFrame(STALL));
    expect(stall.screen).toBe('dungeonmap');
    if (stall.screen !== 'dungeonmap') return;
    expect(stall.map.anchor).toBeNull();
    expect(stall.map.icons.length).toBeGreaterThan(0);
    expect(stall.map.icons.every((icon) => icon.at === null)).toBe(true);

    const farm = await readMap(await jpegFrame(FARM));
    const chest = farm!.icons.find((icon) => icon.kind === 'chest')!;
    const gridless = labelIcons([{ kind: 'chest', screen: chest.screen }], null);
    expect(gridless).toEqual([{ kind: 'chest', screen: { x: 831, y: 629 }, at: null }]);

    const observation: Observation = {
      screen: 'dungeonmap',
      atMs: 0,
      confidence: stall.confidence,
      map: { ...stall.map, icons: gridless },
    };
    expect(nextIntent(state(observation))).toEqual({ kind: 'move', target: { x: 831, y: 629 } });

    // A chest that failed is the chest whose pixel is within 24 px: the re-read at +12/+12 is this
    // one chest, so the route has nothing left to aim at and takes the exit.
    expect(nextIntent(state(observation, [{ x: 843, y: 641 }]))).toEqual({ kind: 'exit' });
    // …and a glyph a lattice step away is a different chest.
    expect(nextIntent(state(observation, [{ x: 867, y: 665 }]))).toEqual({ kind: 'move', target: { x: 831, y: 629 } });
  });
});
