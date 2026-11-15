/**
 * The grid's anchor, decoupled from the party (operator rule 2026-11-15): *the map is static, the party
 * moves*. A frame that draws no chevron is still the map — it names its floor and draws its glyphs — and
 * a floor-fixed glyph indexes the same grid the chevron did. These are the two claims the refactor has
 * to keep, plus the atlas that makes the second one possible.
 *
 * The frames: the one the 99-cycle run of 2026-11-15 stalled on (a 自動移動 pill drawn over the party's
 * marker, so the old reader vetoed a fully drawn floor as `unknown`), and the FFXI 第三区 frame whose
 * 楼梯-门 is the floor's only one.
 */
import { readFile } from 'node:fs/promises';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import type { Frame, MapIcon, MapState } from '../src/contracts.ts';
import { labelIcons, MapPerceiver, readMap, tileOnScreen } from '../src/perception/map.ts';
import { MapAtlas } from '../src/perception/map-atlas.ts';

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
/** The FFXI 第三区 map: exactly one 楼梯-门, and the chevron to learn it from. */
const FFXI = 'screens/2026-11-03-ffxi-map/map-1920.jpg';

/** Every glyph's cell, in a stable order, for comparing two reads of one frame. */
const cellsOf = (map: MapState): string[] =>
  map.icons.map((icon) => `${icon.kind}@${icon.at === null ? 'null' : `${icon.at.x},${icon.at.y}`}`).sort();

describe('a map without the party marker', () => {
  it('is still the map: its floor, its readout and its glyphs are read', async () => {
    const map = await readMap(await jpegFrame(STALL));

    expect(map).not.toBeNull();
    // The readout is the party's cell, drawn by the panel and independent of the chevron.
    expect(map!.player).toEqual({ x: 12, y: 4 });
    expect(map!.titleKey).toBe('600004007f3ffe007ffefe0002032200');
    // Nine glyphs, and not one of them needs a cell to be found.
    expect(map!.icons.length).toBeGreaterThan(0);
  });

  it('publishes no cell and no aim, instead of refusing the frame', async () => {
    const map = await readMap(await jpegFrame(STALL));

    expect(map!.anchor).toBeNull();
    for (const icon of map!.icons) {
      expect(icon.at, icon.kind).toBeNull();
      // The glyph's own pixel is what a tap uses (operator rule: a chest is a place on the screen).
      expect(icon.screen.x).toBeGreaterThan(0);
      expect(icon.screen.y).toBeGreaterThan(0);
    }
    expect(tileOnScreen(map!, { x: 12, y: 4 })).toBeNull();
  });

  it('is named by the perceiver as the map, never as an unknown screen', async () => {
    const observation = await new MapPerceiver().observe(await jpegFrame(STALL));

    expect(observation.screen).toBe('dungeonmap');
    expect(observation.confidence).toBeGreaterThan(0);
  });
});

describe('a floor-fixed glyph as the anchor', () => {
  it('indexes the same grid the chevron did, cell for cell', async () => {
    // One perceiver, two reads of the same frame. The first still anchors on the chevron — the atlas is
    // empty — and teaches the floor's 楼梯-门 cell; the second is asked for the fixed glyph first.
    const perceiver = new MapPerceiver(undefined, undefined, 'static');
    const frame = await jpegFrame(FFXI);

    const first = await perceiver.observe(frame);
    const second = await perceiver.observe(frame);
    expect(first.screen).toBe('dungeonmap');
    expect(second.screen).toBe('dungeonmap');
    if (first.screen !== 'dungeonmap' || second.screen !== 'dungeonmap') return;

    expect(first.map.anchor?.kind).toBe('chevron');
    expect(second.map.anchor?.kind).toBe('stair-door');
    // The claim the refactor makes: the party's marker and the floor's 楼梯-门 are two anchors of **one**
    // grid, so every cell — and the party's own cell — comes out the same.
    expect(cellsOf(second.map)).toEqual(cellsOf(first.map));
    expect(second.map.player).toEqual(first.map.player);
  });

  it('is not preferred in chevron mode, which is the behaviour of the day', async () => {
    const perceiver = new MapPerceiver(undefined, undefined, 'chevron');
    const frame = await jpegFrame(FFXI);

    await perceiver.observe(frame);
    const again = await perceiver.observe(frame);
    if (again.screen !== 'dungeonmap') throw new Error('the fixture must read as a map');
    expect(again.map.anchor?.kind).toBe('chevron');
  });
});

describe('labelIcons', () => {
  const blobs = [
    { kind: 'chest' as const, screen: { x: 960, y: 540 } },
    { kind: 'chest' as const, screen: { x: 996, y: 504 } },
  ];

  it('publishes the pixel alone when there is no anchor', () => {
    expect(labelIcons(blobs, null)).toEqual([
      { kind: 'chest', screen: { x: 960, y: 540 }, at: null },
      { kind: 'chest', screen: { x: 996, y: 504 }, at: null },
    ]);
  });

  it("labels from the anchor's own cell, not the party's", () => {
    // An anchor on cell (3,7) drawn at (100,200): one cell right is +36 px, one cell up is −36 px.
    const icons: MapIcon[] = labelIcons(blobs, { at: { x: 100, y: 200 }, cell: { x: 3, y: 7 }, kind: 'harken' });
    expect(icons.map((icon) => icon.at)).toEqual([{ x: 27, y: -2 }, { x: 28, y: -1 }]);
  });
});

describe('the floor atlas', () => {
  const icon = (kind: MapIcon['kind'], at: { x: number; y: number } | null): MapIcon => ({
    kind, at, screen: { x: 0, y: 0 },
  });

  it('learns only the glyphs that never move, and only cells an anchored read placed', () => {
    const atlas = new MapAtlas();
    atlas.learn('floor-a', [
      icon('stair-door', { x: 4, y: 9 }),
      icon('harken', { x: 1, y: 1 }),
      icon('chest', { x: 8, y: 8 }),
      icon('teleport', null),
    ]);
    expect(atlas.features('floor-a')).toEqual([
      { kind: 'stair-door', cell: { x: 4, y: 9 } },
      { kind: 'harken', cell: { x: 1, y: 1 } },
    ]);
    expect(atlas.floors).toBe(1);
  });

  it('knows nothing about a floor it never read anchored', () => {
    const atlas = new MapAtlas();
    atlas.learn('', [icon('stair-door', { x: 4, y: 9 })]);
    expect(atlas.features('')).toEqual([]);
    expect(atlas.floors).toBe(0);
  });

  it('records one entry for a glyph seen twice on one frame', () => {
    const atlas = new MapAtlas();
    atlas.learn('floor-b', [icon('harken', { x: 2, y: 2 }), icon('harken', { x: 2, y: 2 })]);
    expect(atlas.features('floor-b')).toEqual([{ kind: 'harken', cell: { x: 2, y: 2 } }]);
  });
});
