import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import type { Frame, MapIcon, MapState, RgbaImage } from '../src/contracts.ts';
import { MapPerceiver, panelInk, readMap, readMapDetailed, tileOnScreen } from '../src/perception/map.ts';
import { decodePng } from '../src/perception/ledger.ts';
import type { OcrReadout } from '../src/perception/readout-ocr.ts';
import { floorKeyDistance } from '../src/tasks/steps.ts';

/**
 * R26: the engine hands the World JPEG, not PNG, so the fixtures under test are the JPEGs the
 * engine would produce (`ffmpeg -q:v 6`, measured as the q75-equivalent; see the report). Decoding
 * here mirrors the source: `jpeg-js` into RGBA, then a Frame whose `toRgba()` returns that image.
 */
const FIXTURES = new URL('../testdata/nav-1024-0213/', import.meta.url);

/**
 * The live 2026-11-01 maps the parser refused while a human read them instantly — both refused the
 * farm loop with an unknown screen. They are fixtures so the next regression names them:
 * 第三区's panel border fused with the X label, 第四区's title strip is lit by the lava wall behind
 * the translucent panel.
 */
const LIVE_MAPS = new URL('../testdata/nav-2026-11-01-maps/', import.meta.url);

async function liveMapFrame(name: string): Promise<Frame> {
  const bytes = await readFile(new URL(name, LIVE_MAPS));
  const decoded = jpeg.decode(bytes, { useTArray: true });
  const image: RgbaImage = { data: decoded.data, width: decoded.width, height: decoded.height };
  return { atMs: 1, width: decoded.width, height: decoded.height, toRgba: async () => image };
}

async function jpegFrame(name: string, atMs = 4_000): Promise<Frame> {
  const bytes = await readFile(new URL(name, FIXTURES));
  const decoded = jpeg.decode(bytes, { useTArray: true });
  const image: RgbaImage = { data: decoded.data, width: decoded.width, height: decoded.height };
  return {
    atMs,
    width: decoded.width,
    height: decoded.height,
    toRgba: async () => image,
  };
}

const cell = (point: { x: number; y: number }) => `${point.x},${point.y}`;

describe('the live map frames of 2026-11-01', () => {
  it('reads 第三区 whose panel border fused with the X label', async () => {
    const map = await readMap(await liveMapFrame('third-2f.jpg'));
    expect(map).not.toBeNull();
    expect(map!.player).toEqual({ x: 13, y: 25 });
  });

  it('reads 第四区 whose title strip is lit by the wall behind the translucent panel', async () => {
    const map = await readMap(await liveMapFrame('fourth-2f.jpg'));
    expect(map).not.toBeNull();
    expect(map!.player).toEqual({ x: 19, y: 2 });
  });
});

describe('the atlas digits (2026-11-07)', () => {
  it('reads a floor whose readout carries a digit the atlas first lacked', async () => {
    // Live 2026-11-07 01:43: the readout reached X:16 and every frame refused with
    // `readout-digit-unmatched` — the atlas held 0,1,2,3,4,5,7,9 and no 6. The loop stalled for 45 s and
    // the run stopped. The frame is the live client's own capture (q75, 1920x1080).
    const url = new URL('../testdata/screens/2026-11-07-map-refused/map-1920.jpg', import.meta.url);
    const bytes = await readFile(url);
    const decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
    const image: RgbaImage = { data: decoded.data, width: decoded.width, height: decoded.height };
    const frame: Frame = { atMs: 0, width: decoded.width, height: decoded.height, toRgba: async () => image };
    const map = await readMap(frame);
    expect(map).not.toBeNull();
    expect(map!.player).toEqual({ x: 16, y: 4 });
    expect(map!.titleKey).toBe('000000007f3ffe007ffeff00220bb600');
  });
});

describe('the 楼梯-门 icon (operator name, 2026-11-03)', () => {
  it('is found on the FFXI 第三区-城内2F map, one cell from the party', async () => {
    // The door-with-arrow glyph the operator sent: the stair entrance to the next floor. The operator's
    // rule: the farm's area is beside it and the harken teleports far from the farm, so the climb walks
    // to this icon. The frame is the live capture kept for the reader work.
    const url = new URL('../testdata/screens/2026-11-03-ffxi-map/map-1920.jpg', import.meta.url);
    const bytes = await readFile(url);
    const image = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
    const map = await readMap({
      atMs: 0,
      width: image.width,
      height: image.height,
      toRgba: async () => ({ data: image.data, width: image.width, height: image.height }),
    });
    expect(map).not.toBeNull();
    expect(map!.player).toEqual({ x: 13, y: 25 });
    const stairs = map!.icons
      .filter((icon) => icon.kind === 'stair-door')
      .map(({ kind, at }) => ({ kind, at }));
    expect(stairs).toEqual([{ kind: 'stair-door', at: { x: 13, y: 26 } }]);
  });

  // The live run 2026-11-03 21:34 stopped on exactly this: the same floor read six cells and one row
  // away (player 7,24) and the icon vanished, because the search lattice rides with the party's
  // chevron while the glyph is drawn a few px off the cell centre. The reader seeds around the cell
  // before sweeping, so the glyph is found from any party position.
  //
  // **Skipped, not deleted** (2026-11-08): the frame it was written against was scratch —
  // `.tmp/map-live2.jpg` — and the scratch clean deleted it. It was never in git, so the claim has no
  // evidence left to run against; the skip keeps the claim beside the code it guards while the frame
  // is re-captured into `testdata/screens/2026-11-08-moved-party/` (task t-mw7bd15m-jnzs3k). The 第三区
  // test above still proves the glyph is found on a committed frame; only the moved-party case is open.
  it.skip('is found again after the party moves, at the same tile (fixture lost: t-mw7bd15m-jnzs3k)', async () => {
    const url = new URL('../testdata/screens/2026-11-08-moved-party/map-1920.jpg', import.meta.url);
    const bytes = await readFile(url);
    const image = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
    const map = await readMap({
      atMs: 0,
      width: image.width,
      height: image.height,
      toRgba: async () => ({ data: image.data, width: image.width, height: image.height }),
    });
    expect(map).not.toBeNull();
    expect(map!.player).toEqual({ x: 7, y: 24 });
    expect(map!.icons.filter((icon) => icon.kind === 'stair-door')).toEqual([
      { kind: 'stair-door', at: { x: 13, y: 26 } },
    ]);
  });
});

describe('readMap', () => {
  it('reads the floor token, the party cell and the icons from map.jpg', async () => {
    const map = await readMap(await jpegFrame('map.jpg'));

    expect(map).not.toBeNull();
    // R27: the Latin token only — the localized half is a one-sample atlas entry and is not read.
    expect(map!.floorTitle).toBe('B1F');
    // The readout says X: 20 Y: 14 (research §3, §13); the old 19/21 is popup.png's reading.
    expect(map!.player).toEqual({ x: 20, y: 14 });

    const chests = map!.icons
      .filter((icon) => icon.kind === 'chest')
      .map((icon) => cell(icon.at!))
      .sort();
    expect(chests).toEqual(['18,9', '23,13', '8,8']);

    // The hazard is the cell directly north of the party (research §6).
    expect(map!.icons.filter((icon) => icon.kind === 'hazard').map((icon) => cell(icon.at!))).toEqual([
      '20,15',
    ]);

    // One sample, unproven (research §6, §9): the template is exact here because it came from this
    // floor, so this asserts the pipeline, not that the glyph generalizes.
    expect(map!.icons.some((icon) => icon.kind === 'stairs')).toBe(true);

    // The harken: the white sparkle the operator changes floor by, matched at two drawn sizes
    // (12 px here, 16 px on 第三区) — cell (20,21), the floor's only one.
    expect(map!.icons.filter((icon) => icon.kind === 'harken').map((icon) => cell(icon.at!))).toEqual(['20,21']);

    // contracts §3 `origin`: the chevron's own screen point, the anchor every tile click is placed
    // from. The canvas scrolls, so this is the only absolute position a walk may use. It is a blob
    // centroid, hence fractional: a half pixel is nothing against a 36 px cell.
    expect(map!.anchor!.at.x).toBeCloseTo(1_212.7, 0);
    expect(map!.anchor!.at.y).toBeCloseTo(569.3, 0);
    expect(map!.anchor!.cell).toEqual(map!.player);
  });

  it('reads the map behind the automove banner', async () => {
    const map = await readMap(await jpegFrame('popup.jpg'));

    expect(map).not.toBeNull();
    expect(map!.floorTitle).toBe('B1F');
    expect(map!.player).toEqual({ x: 19, y: 21 });
    expect(map!.icons.filter((icon) => icon.kind === 'chest')).toHaveLength(2);
    expect(map!.icons.some((icon) => icon.kind === 'hazard')).toBe(true);
  });

  it('refuses the HUD-only frame instead of misreading it as a map', async () => {
    expect(await readMap(await jpegFrame('minimap-and-hud.jpg'))).toBeNull();
  });

  it('refuses a readout glyph that the template atlas cannot match', async () => {
    const frame = await jpegFrame('map.jpg');
    const image = await frame.toRgba();
    const data = Uint8Array.from(image.data);

    // Overwrite the X tens digit (x 1041–1046, y 900–911) with a pattern no digit template covers.
    for (let y = 900; y < 912; y += 1) {
      for (let x = 1041; x < 1047; x += 1) {
        const value = (x + y) % 2 === 0 ? 255 : 0;
        const offset = (y * image.width + x) * 4;
        data[offset] = value;
        data[offset + 1] = value;
        data[offset + 2] = value;
        data[offset + 3] = 255;
      }
    }

    const mutated: Frame = {
      ...frame,
      toRgba: async () => ({ data, width: image.width, height: image.height }),
    };

    expect(await readMap(mutated)).toBeNull();
  });

  it('refuses a frame of another size rather than mis-scaling the fixed rects', async () => {
    const image: RgbaImage = { data: new Uint8Array(64 * 64 * 4), width: 64, height: 64 };
    const frame: Frame = { atMs: 1, width: 64, height: 64, toRgba: async () => image };

    expect(await readMap(frame)).toBeNull();
  });
});

/**
 * The 第二区-城内1F canvas (2026-11-08): the map that stranded the run.
 *
 * It is legible and draws **13 047 px** of panel white ink — short of the 15 000 the 第三区/第四区
 * captures had set — which is why a hard ink floor once refused it. The ink is now **a measurement,
 * not a check** (operator rule 2026-11-10: a map is identified by its floor title and its coordinate
 * readout), so the counts below are kept as the corpus's own record. The saved JPEG still refuses at
 * `readout-digit-unmatched` — the usual JPEG-vs-raw asymmetry, not the ink.
 */
describe('the 第二区-城内1F canvas (2026-11-08)', () => {
  const SECOND_2F = new URL('../testdata/screens/2026-11-08-second-2f/map-1920.jpg', import.meta.url);

  it('draws 13 047 px of panel ink — a corpus measurement, not a gate', async () => {
    const bytes = await readFile(SECOND_2F);
    const decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
    const image: RgbaImage = { data: decoded.data, width: decoded.width, height: decoded.height };

    expect(panelInk(image)).toBe(13_047);
    // The control the floor must keep out: the 3-D view with its HUD, whose readout refuses first and
    // whose white ink is an order of magnitude short.
    const hud = await jpegFrame('minimap-and-hud.jpg');
    expect(panelInk(await hud.toRgba())).toBe(1_330);
  });

  it('is refused on this JPEG at the readout, not at the ink — the raw frame passed the readout', async () => {
    // The saved frame is the World's own snapshot (q75). It cannot prove the live read: the encode
    // smears a readout digit. It can prove the gate moved, which is what this pins.
    const bytes = await readFile(SECOND_2F);
    const decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
    const frame: Frame = {
      atMs: 0,
      width: decoded.width,
      height: decoded.height,
      toRgba: async () => ({ data: decoded.data, width: decoded.width, height: decoded.height }),
    };

    expect(await readMapDetailed(frame)).toEqual({ ok: false, gate: 'readout-digit-unmatched' });
  });
});

/**
 * The 2026-11-10 farm-floor frame (the live 3-cycle run): the loop had climbed to 第四区-城内2F深处-
 * and both the title and the coordinate readout parsed, but the ink metric put the screen at 0.42 —
 * under the 0.5 act floor — so the orientation could not confirm the floor and the escalation's
 * fallback walked the party off it. The operator's rule is what this frame retired: a map is its
 * floor title and its coordinate readout, never a band on its ink.
 */
describe('the 2026-11-10 farm-floor map (the ink metric it retired)', () => {
  const FARM = new URL('../testdata/screens/2026-11-10-farm-map-042/map.jpg', import.meta.url);

  it('reads the floor by title and readout, with no ink band in the confidence', async () => {
    const decoded = jpeg.decode(await readFile(FARM), { useTArray: true, formatAsRGBA: true });
    const image: RgbaImage = { data: decoded.data, width: decoded.width, height: decoded.height };
    const frame: Frame = { atMs: 0, width: image.width, height: image.height, toRgba: async () => image };

    const detailed = await readMapDetailed(frame);
    expect(detailed.ok).toBe(true);
    if (!detailed.ok) return;
    expect(detailed.map.titleKey).toBe('000000007f3ffe007ffeff00220bb600');
    expect(detailed.map.player).toEqual({ x: 21, y: 1 });
    // The title's ncc is the cap; the ink that used to weigh it down (11 534 px) is gone.
    expect(detailed.confidence).toBe(0.85);
    expect(detailed.confidence).toBeGreaterThanOrEqual(0.5);
    expect(detailed.evidence.metrics).toEqual([]);
  });
});

/**
 * The lit-wall map of 2026-11-09 (live run 8). The party reached 第三区-城内2F- (the plan's farm
 * floor), opened the map, and the reader refused it — `readMapDetailed` →
 * `{ ok: false, gate: 'lattice-support' }`.
 * The loop then sat on an unnamed frame until the stall clock ended the session: 0 cycles, exit 2.
 *
 * The frame is lossless (PNG, the World's own snapshot), 1920×1080, and the first in the corpus whose
 * lattice is dragged by a lit **structured** wall behind the translucent panel (window ledges and gold
 * veins). Measured on it: panel ink **35 033 px**, **16** detected X lines, and
 *
 * | selection | pitch | phase | rms | support |
 * | --- | --- | --- | --- | --- |
 * | lowest rms (the code before Task 4) | 36.00 | 4.2 | 5.60 | **5** |
 * | most support | 35.90 | 9.7 | 6.25 | **11** |
 *
 * The gate needs 6, so the rms-optimal grid refused a map the other grid explains 11 of its 16 lines
 * with. The committed maps are unaffected because there the two grids coincide (each is recorded in a
 * comment beside the frame it reads). The same session's other saved frame — the 3-D view with no map
 * open — is kept beside it so that refusal is pinned on a committed frame, not on a scratch path; it
 * is a **JPEG** because its only role is "a 3-D view must not read as a map" and no lattice measurement
 * depends on its pixels (310 KB against the lossless frame's 3.3 MB). The map frame stays PNG: its
 * pixel measure is the whole point.
 */
describe('the lit-wall map of 2026-11-09 (live run 8)', () => {
  const LIT_WALL = new URL('../testdata/screens/2026-11-09-map-lit-wall/', import.meta.url);

  /** The map frame is lossless PNG; its 3-D companion is a JPEG (no measurement depends on it). */
  async function frameOf(name: string): Promise<Frame> {
    const bytes = await readFile(new URL(name, LIT_WALL));
    if (name.endsWith('.png')) {
      const image = decodePng(bytes);
      return { atMs: 1_000, width: image.width, height: image.height, toRgba: async () => image };
    }
    const decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
    const image: RgbaImage = { data: new Uint8Array(decoded.data), width: decoded.width, height: decoded.height };
    return { atMs: 1_000, width: image.width, height: image.height, toRgba: async () => image };
  }

  it('reads the floor through the wall lit behind the translucent panel', async () => {
    const frame = await frameOf('map-1920.png');

    const detailed = await readMapDetailed(frame);
    expect(detailed).toMatchObject({ ok: true });
    // **The residual penalty reads the canvas's best-case grid, not the fit's.** The selected grid is
    // 1.12 px over its 10 inliers (a number ≤ the 2 px tolerance by construction, so it can never trip
    // `LATTICE_CLEAN_RMS`), while the least-squares grid the search evaluates before selecting is
    // **5.60 px** over all 16 detected X lines (7.40 px on the Y axis). The lit wall is lit runs no grid
    // explains, so the frame costs confidence — 0.80 — even though the map itself is clean.
    expect(detailed).toMatchObject({ ok: true, confidence: 0.8 });
    const map = await readMap(frame);
    expect(map).not.toBeNull();
    // The readout the operator saw on screen: X: 7 Y: 24.
    expect(map!.player).toEqual({ x: 7, y: 24 });

    // **Finding, recorded, not hidden.** The brief expected the task file's key
    // `000000007f3ffe007ffeff00220bb600`. This frame's title bar visibly reads 第三区-城内2F- (the
    // frame is beside this test) and its ink profile is the `0c0280…` family that every
    // 第三区-城内2F- capture in the corpus reads — 2026-10-24 third-floor.jpg, 2026-10-25
    // third-floor-harken.jpg (the same X: 7 Y: 24 cell, 1 bit away) and 2026-11-03 ffxi-map. The
    // brief's key is the one the 第四区-城内2F深处- frames read (2026-11-07-map-refused, the 2026-10-24
    // map.jpg, 2026-10-31 fourth-floor-live). The two are 32 bits apart, so once this task's lattice
    // gate passes, `isExpectedFloor` (tolerance 16) still refuses the frame — the run's own log lines
    // "off the task floor; the orientation is re-armed". Task 4 owns the lattice; the floor bookkeeping
    // is reported, not changed here.
    expect(map!.titleKey).toBe('0c0280000deff0000d7ffc0008c37000');
    expect(floorKeyDistance(map!.titleKey, '000000007f3ffe007ffeff00220bb600')).toBe(32);

    const of = (kind: MapIcon['kind']): string[] =>
      map!.icons.filter((icon) => icon.kind === kind).map((icon) => cell(icon.at!)).sort();
    // The floor's own markers, at the cells the 2026-10-25 capture of it reads from the same party
    // cell: the harken and the holes are fixed features on this floor, the chests are the session's
    // spawn (this one draws 9,11 and 23,9 where that session spawned 25,8). The glyphs are placed
    // from the chevron, so reading them proves the refined phase kept the chevron on its cell.
    expect(of('harken')).toEqual(['6,24']);
    expect(of('hole')).toEqual(['1,17', '20,8']);
    // The stairs the loop was walking to when the run stalled: "the walk to 13,26 was not aimed".
    expect(of('stair-door')).toEqual(['13,26']);
  });

  it('still refuses the 3-D view the same run saved, at the readout', async () => {
    const frame = await frameOf('three-d-1920.jpg');

    expect(await readMap(frame)).toBeNull();
    expect(await readMapDetailed(frame)).toEqual({ ok: false, gate: 'readout-labels' });
  });

  it('still refuses the chest QTE frame, at the readout', async () => {
    const url = new URL('../testdata/chest/2026-10-24-live-qte/open-00.jpg', import.meta.url);
    const decoded = jpeg.decode(await readFile(url), { useTArray: true, formatAsRGBA: true });
    const image: RgbaImage = { data: new Uint8Array(decoded.data), width: decoded.width, height: decoded.height };
    const frame: Frame = { atMs: 1_000, width: image.width, height: image.height, toRgba: async () => image };

    expect(await readMap(frame)).toBeNull();
    expect(await readMapDetailed(frame)).toEqual({ ok: false, gate: 'readout-labels' });
  });
});

/**
 * The **second** frame the support selection recovers (2026-11-03, the stair-door pill). The
 * rms-optimal selection refused it at `lattice-support` exactly as it refused the lit-wall frame
 * above; it reads now, measured: title key `0c0280000c6ff0000c6ffc0008437000` (the 第三区-城内2F-
 * family), party cell X: 7 Y: 24, **5** icons. It is pinned here beside the lit-wall case as the
 * evidence that the lit wall was not a one-frame accident. Nothing else pinned this frame's map read
 * (`tests/automove.test.ts` uses it as a scene), which is why the recovery went unrecorded in Task 4.
 */
describe('the second map the support selection recovers (2026-11-03 stair-door pill)', () => {
  it('reads the 第三区 floor from a capture the rms-optimal grid refused', async () => {
    const url = new URL('../testdata/nav-2026-11-03-stairdoor-pill/pill-below-cell.jpg', import.meta.url);
    const decoded = jpeg.decode(await readFile(url), { useTArray: true, formatAsRGBA: true });
    const image: RgbaImage = { data: new Uint8Array(decoded.data), width: decoded.width, height: decoded.height };
    const frame: Frame = { atMs: 1_000, width: image.width, height: image.height, toRgba: async () => image };

    const map = await readMap(frame);
    expect(map).not.toBeNull();
    expect(map!.titleKey).toBe('0c0280000c6ff0000c6ffc0008437000');
    expect(map!.player).toEqual({ x: 7, y: 24 });
    expect(map!.icons).toHaveLength(5);
    // The floor's **fixed** markers, at the cells the 2026-10-25 capture of it reads from the same
    // party cell — the same three the lit-wall case pins. The count alone would pass a one-cell phase
    // shift that kept five glyphs, which is the failure this frame's recovery could hide.
    const of = (kind: MapIcon['kind']): string[] =>
      map!.icons.filter((icon) => icon.kind === kind).map((icon) => cell(icon.at!)).sort();
    expect(of('harken')).toEqual(['6,24']);
    expect(of('hole')).toEqual(['1,17', '20,8']);
    expect(of('stair-door')).toEqual(['13,26']);
  });
});

/**
 * The readout of 2026-11-08 (task t-mw6m7445-0f5vgk): the live 第四区-城内2F frame whose `X: 13 Y: 2`
 * the farm refused for 5.5 min, at `readout-runs`, with the map drawn plainly. The band here is that
 * frame's own pixels, byte for byte: the capture is lossless, while the run's JPEG snapshots had
 * already smoothed the one column that splits the glyph, which is why the refusal would not reproduce
 * from them. The rest of the canvas is the 第四区 map fixture, so every other gate is one a live
 * frame passes and only the readout is on trial.
 */
describe('the live readout of 2026-11-08', () => {
  it('reads X: 13 Y: 2 whose 3 has a column the chrome filter hides', async () => {
    const band = await readFile(new URL('../testdata/screens/2026-11-08-readout-split/band-130x16.rgba', import.meta.url));
    const frame = await liveMapFrame('fourth-2f.jpg');
    const image = await frame.toRgba();
    const data = Uint8Array.from(image.data);
    // The band's own rect, as map.ts measures it (READOUT_X 1010, READOUT_Y 898, 130 × 16).
    for (let y = 0; y < 16; y += 1) {
      for (let x = 0; x < 130; x += 1) {
        const from = (y * 130 + x) * 4;
        const to = ((898 + y) * image.width + 1010 + x) * 4;
        data[to] = band[from]!;
        data[to + 1] = band[from + 1]!;
        data[to + 2] = band[from + 2]!;
        data[to + 3] = 255;
      }
    }
    const mutated: Frame = {
      ...frame,
      toRgba: async () => ({ data, width: image.width, height: image.height }),
    };

    const map = await readMap(mutated);
    expect(map).not.toBeNull();
    expect(map!.player).toEqual({ x: 13, y: 2 });
  });
});

/**
 * The refusal names its gate (task t-mvmuxnkc-jveshn). `readMap` keeps answering `null`; the detailed
 * reader is what a diagnosis reads, so a live refusal costs one call on the saved frame instead of a
 * bisected copy of the parser.
 */
describe('readMapDetailed — a refusal names the gate that refused it', () => {
  it('names the size gate for a frame that is not 1920x1080', async () => {
    const image: RgbaImage = { data: new Uint8Array(64 * 64 * 4), width: 64, height: 64 };
    const frame: Frame = { atMs: 1, width: 64, height: 64, toRgba: async () => image };

    expect(await readMapDetailed(frame)).toEqual({ ok: false, gate: 'unsupported-size' });
  });

  it('names the gate that refuses the HUD-only frame', async () => {
    expect(await readMapDetailed(await jpegFrame('minimap-and-hud.jpg')))
      .toEqual({ ok: false, gate: 'readout-labels' });
  });

  it('names the digit gate when a readout glyph matches no template', async () => {
    const frame = await jpegFrame('map.jpg');
    const image = await frame.toRgba();
    const data = Uint8Array.from(image.data);

    // The same mutation the refusal test above uses: the X tens digit becomes a checkerboard.
    for (let y = 900; y < 912; y += 1) {
      for (let x = 1041; x < 1047; x += 1) {
        const value = (x + y) % 2 === 0 ? 255 : 0;
        const offset = (y * image.width + x) * 4;
        data[offset] = value;
        data[offset + 1] = value;
        data[offset + 2] = value;
        data[offset + 3] = 255;
      }
    }

    const mutated: Frame = {
      ...frame,
      toRgba: async () => ({ data, width: image.width, height: image.height }),
    };

    expect(await readMapDetailed(mutated)).toEqual({ ok: false, gate: 'readout-digit-unmatched' });
  });

  it('names a decode failure rather than folding it into a refusal', async () => {
    const frame: Frame = {
      atMs: 1,
      width: 1920,
      height: 1080,
      toRgba: async () => {
        throw new Error('decode failed');
      },
    };

    expect(await readMapDetailed(frame)).toEqual({ ok: false, gate: 'decode-failed' });
  });
});

describe('MapPerceiver', () => {
  it('reports a dungeonmap observation with its confidence and the frame time', async () => {
    const frame = await jpegFrame('map.jpg', 12_345);
    const observation = await new MapPerceiver().observe(frame);

    expect(observation.screen).toBe('dungeonmap');
    if (observation.screen !== 'dungeonmap') return;
    expect(observation.atMs).toBe(12_345);
    expect(observation.confidence).toBeGreaterThanOrEqual(0.7);
    expect(observation.confidence).toBeLessThanOrEqual(1);
    expect(observation.map.floorTitle).toBe('B1F');
  });

  it('reports unknown with confidence 0 for the HUD-only frame', async () => {
    const frame = await jpegFrame('minimap-and-hud.jpg', 7_000);
    const observation = await new MapPerceiver().observe(frame);

    expect(observation).toEqual({ screen: 'unknown', atMs: 7_000, confidence: 0 });
  });
});

/**
 * The readout OCR gate (2026-11-14): the process runs only on a frame whose structure is a map.
 *
 * The measured problem: through the production perceiver the escalation spawned a Python OCR on the
 * character page, the 一键恢复 dialog, the Dungeon Select page, the battle panel, the message box, the
 * inn and the town — seven of nine real screens, 4.0–4.5 s per frame, every one returning null. The
 * readout is the first gate a full-size, non-blank frame reaches — the one every measured non-map
 * screen fails — so a frame the digit reader refuses is only evidence of a map when the rest of the
 * parse passes. These tests count spawned processes, not a mock of the seam: the
 * fake runner's "interpreter" is this Node binary and its "script" appends one line per call.
 */
describe('the readout OCR escalation (2026-11-14)', () => {
  /**
   * A runner whose "interpreter" is this Node binary. Each call spawns the script below, which appends
   * one line to a counter file and then answers with the integers a readout carries. calls() reads the
   * file, so it is the number of processes actually spawned — the cost this task removes.
   */
  function countingOcr(texts: readonly string[] = ['X: 5', 'Y: 7']): {
    readonly ocr: OcrReadout;
    calls: () => number;
    done: () => void;
  } {
    const dir = mkdtempSync(join(tmpdir(), 'wvd-ocr-count-'));
    const counter = join(dir, 'calls.log');
    const script = join(dir, 'fake-ocr.cjs');
    const answer = JSON.stringify({ ok: true, texts, lines: [] }) + '\n';
    writeFileSync(
      script,
      [
        "const fs = require('node:fs');",
        "fs.appendFileSync(" + JSON.stringify(counter) + ", 'call\\n');",
        'process.stdout.write(' + JSON.stringify(answer) + ');',
        '',
      ].join('\n'),
    );
    return {
      ocr: { python: process.execPath, script, timeoutMs: 20_000 },
      calls: () =>
        existsSync(counter) ? readFileSync(counter, 'utf8').split('\n').filter(Boolean).length : 0,
      done: () => rmSync(dir, { recursive: true, force: true }),
    };
  }

  /** A committed screen, decoded exactly as the engine hands it over (JPEG at 1920x1080). */
  async function screenFrame(relative: string): Promise<Frame> {
    const bytes = await readFile(new URL('../testdata/' + relative, import.meta.url));
    const decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
    const image: RgbaImage = { data: decoded.data, width: decoded.width, height: decoded.height };
    return { atMs: 0, width: decoded.width, height: decoded.height, toRgba: async () => image };
  }

  it('spawns no OCR process for the character page', async () => {
    const fake = countingOcr();
    try {
      const observation = await new MapPerceiver(fake.ocr).observe(
        await screenFrame('screens/2026-11-03-character-page/page-1920.jpg'),
      );

      expect(observation).toEqual({ screen: 'unknown', atMs: 0, confidence: 0 });
      // Measured 2026-11-14: one spawn here cost 4 497 ms through the production perceiver.
      expect(fake.calls()).toBe(0);
    } finally {
      fake.done();
    }
  });

  // The seven non-map screens the production perceiver spawned on, 4.0-4.5 s each (measured
  // 2026-11-14). The character page is its own test above because the RED output names it.
  it('spawns no OCR process for the six other measured non-map screens', async () => {
    for (const relative of [
      'screens/2026-11-06-inn/inn-service-1920.jpg',
      'frames/town-0.jpg',
      'screens/2026-11-09-heal/quick-heal-1920.jpg',
      'screens/2026-11-09-dungeon-select/frame.jpg',
      'screens/2026-11-07-battle-panel/panel-1920.jpg',
      'screens/2026-11-06-message/message-1920.jpg',
    ]) {
      const fake = countingOcr();
      try {
        const observation = await new MapPerceiver(fake.ocr).observe(await screenFrame(relative));

        expect(observation, relative).toEqual({ screen: 'unknown', atMs: 0, confidence: 0 });
        expect(fake.calls(), relative).toBe(0);
      } finally {
        fake.done();
      }
    }
  });

  it('spawns no OCR process for a map whose digits parse', async () => {
    const fake = countingOcr();
    try {
      const observation = await new MapPerceiver(fake.ocr).observe(
        await screenFrame('screens/2026-11-10-farm-map-042/map.jpg'),
      );

      expect(observation.screen).toBe('dungeonmap');
      expect(fake.calls()).toBe(0);
    } finally {
      fake.done();
    }
  });

  // The brief named this frame as still refusing its readout; the 2026-11-07 atlas measurement is
  // what added digit 6 (src/perception/map.ts:470-473), and the frame has read its own digits since.
  // Kept as the control it is: a real map that never needed the process.
  it('spawns no OCR process for the 2026-11-07 atlas frame - its digits parse now', async () => {
    const fake = countingOcr();
    try {
      const observation = await new MapPerceiver(fake.ocr).observe(
        await screenFrame('screens/2026-11-07-map-refused/map-1920.jpg'),
      );

      expect(observation.screen).toBe('dungeonmap');
      expect(fake.calls()).toBe(0);
    } finally {
      fake.done();
    }
  });

  // 2026-11-08 第二区-城内1F: a legible map whose saved JPEG smears a readout digit (the encode
  // asymmetry the readout test above pins), so the readout is the *only* piece the parse is missing.
  it('escalates a real map whose readout refuses, and feeds the numbers back in', async () => {
    const fake = countingOcr();
    try {
      const observation = await new MapPerceiver(fake.ocr).observe(
        await screenFrame('screens/2026-11-08-second-2f/map-1920.jpg'),
      );

      expect(fake.calls()).toBe(1);
      expect(observation.screen).toBe('dungeonmap');
      if (observation.screen !== 'dungeonmap') return;
      expect(observation.map.player).toEqual({ x: 5, y: 7 });
    } finally {
      fake.done();
    }
  });

  it('keeps the original refusal when the OCR answers no coordinate pair', async () => {
    const frame = await screenFrame('screens/2026-11-08-second-2f/map-1920.jpg');
    const without = await new MapPerceiver().observe(frame);
    const fake = countingOcr(['X: 5']);
    try {
      const observation = await new MapPerceiver(fake.ocr).observe(frame);

      // One spawn, exactly: `readNumbersViaOcr` starts one process per call and the escalation calls
      // it once, so this also pins "no loop".
      expect(fake.calls()).toBe(1);
      // A spawn alone changes nothing: both observations are `unknown` at 0, so this equality pins
      // that the answer did not move — not which gate refused it — beside the one process above.
      expect(observation).toEqual(without);
      expect(observation).toEqual({ screen: 'unknown', atMs: 0, confidence: 0 });
    } finally {
      fake.done();
    }
  });
});

/**
 * R27a: the floor's title fingerprint. The FFXI collab floors print a Chinese title where the
 * Latin slots expect `B1F`; the fingerprint is what makes those floors nameable at all. Measured
 * 2026-10-24 on the live game (1920×1080, `第四区-城内2F深处-`).
 */
describe('readMap — the floor title fingerprint', () => {
  const FFXI = new URL('../testdata/nav-2026-10-24-ffxi4f/', import.meta.url);

  async function ffxiFrame(name: string): Promise<Frame> {
    const bytes = await readFile(new URL(name, FFXI));
    const decoded = jpeg.decode(bytes, { useTArray: true });
    const image: RgbaImage = { data: decoded.data, width: decoded.width, height: decoded.height };
    return { atMs: 1_000, width: decoded.width, height: decoded.height, toRgba: async () => image };
  }

  it('reads a map whose title is not Latin, with the measured key', async () => {
    const map = await readMap(await ffxiFrame('map.jpg'));

    expect(map).not.toBeNull();
    expect(map!.floorTitle).toBe('');
    expect(map!.titleKey).toBe('000000007f3ffe007f7efe00220ba600');
    // The readout is still the gate that proves this is a map: X: 11 Y: 23 on the captured frame.
    expect(map!.player).toEqual({ x: 11, y: 23 });
  });

  it('keeps the Latin token and gives it a key too', async () => {
    const map = await readMap(await jpegFrame('map.jpg'));

    expect(map!.floorTitle).toBe('B1F');
    expect(map!.titleKey).toBe('0000c00003e6c00003efe00003874000');
  });

  it('gives two floors different keys', async () => {
    const latin = await readMap(await jpegFrame('map.jpg'));
    const ffxi = await readMap(await ffxiFrame('map.jpg'));

    expect(latin!.titleKey).not.toBe(ffxi!.titleKey);
  });

  // Measured 2026-10-31: this frame is refused at the readout band and never reaches the floor-key
  // gate; the gate's name is pinned by the readMapDetailed test above.
  it('still refuses the HUD frame, at the readout band', async () => {
    expect(await readMap(await jpegFrame('minimap-and-hud.jpg'))).toBeNull();
  });
});

/**
 * The FFXI collab floors are translucent over the 3D view, so the map panel carries the scene's
 * glow; the readout band also picks up the panel's scrollbar. Both are handled (R28, R29) and this
 * is the frame class that first exposed them.
 */
describe('readMap — the FFXI third floor', () => {
  const FFXI = new URL('../testdata/nav-2026-10-24-ffxi4f/', import.meta.url);

  async function ffxiFrame(name: string): Promise<Frame> {
    const bytes = await readFile(new URL(name, FFXI));
    const decoded = jpeg.decode(bytes, { useTArray: true });
    const image: RgbaImage = { data: decoded.data, width: decoded.width, height: decoded.height };
    return { atMs: 1_000, width: decoded.width, height: decoded.height, toRgba: async () => image };
  }

  it('reads the floor, the party cell and three chests', async () => {
    const map = await readMap(await ffxiFrame('third-floor.jpg'));

    expect(map).not.toBeNull();
    expect(map!.player).toEqual({ x: 13, y: 23 });
    const chests = map!.icons.filter((icon) => icon.kind === 'chest').map((icon) => cell(icon.at!)).sort();
    expect(chests).toEqual(['5,16', '6,17', '9,13']);
    // The floor the route farms: its chevron is what a tile walk is aimed from.
    expect(map!.anchor!.at.x).toBeCloseTo(959.5, 0);
    expect(map!.anchor!.at.y).toBeCloseTo(264.7, 0);
    expect(map!.anchor!.cell).toEqual(map!.player);
  });

  it('keeps the floor key under the harken glow, within the gate tolerance', async () => {
    const clean = await readMap(await ffxiFrame('third-floor.jpg'));
    const glow = await readMap(await ffxiFrame('third-floor-glow.jpg'));

    expect(glow).not.toBeNull();
    expect(glow!.player).toEqual({ x: 7, y: 24 });
    // R27b: the glow shifts a couple of bits; the task's gate compares with a small tolerance.
    expect(floorKeyDistance(clean!.titleKey, glow!.titleKey)).toBeLessThanOrEqual(8);
  });

  it('reads the same markers after the party walked and the harken glows', async () => {
    const clean = await readMap(await ffxiFrame('third-floor.jpg'));
    const glow = await readMap(await ffxiFrame('third-floor-glow.jpg'));

    // The glow capture is the same floor after the party walked from X: 13 Y: 23 to the harken
    // (X: 7 Y: 24); the canvas scrolls by 210 px but a mark does not move. Measured 2026-10-31:
    // this frame used to read its harken and nothing else, because the icon cells were placed from
    // the lattice fit's phase (2 px off in Y on this translucent frame) instead of the chevron.
    const of = (map: MapState, kind: MapIcon['kind']): string[] =>
      map.icons.filter((icon) => icon.kind === kind).map((icon) => cell(icon.at!)).sort();
    expect(of(glow!, 'chest')).toEqual(of(clean!, 'chest'));
    expect(of(glow!, 'hole')).toEqual(of(clean!, 'hole'));
    expect(of(glow!, 'harken')).toEqual(of(clean!, 'harken'));
  });
});

/**
 * The live capture the World refused on 2026-10-25 (task t-mvmln6jh-zy0cij). With the party standing
 * at the harken, its light column lights long runs of the panel's row profile, the residual quality
 * test read 7.86 px against the 6.5 ceiling, and `status` answered `unknown` 0.2 for a map the rest
 * of the gates had already read. The X axis of the same frame is clean; G6 now counts the lines one
 * 36-px grid explains (support) instead of the residual every lit run leaves. The frame is the
 * session's own 1920×1080 capture, committed unmodified.
 */
describe('readMap — the live 第三区 capture the glow refused (2026-10-25)', () => {
  const LIVE = new URL('../testdata/nav-2026-10-25-ffxi4f/', import.meta.url);

  async function liveFrame(name: string): Promise<Frame> {
    const bytes = await readFile(new URL(name, LIVE));
    const decoded = jpeg.decode(bytes, { useTArray: true });
    const image: RgbaImage = { data: decoded.data, width: decoded.width, height: decoded.height };
    return { atMs: 1_000, width: decoded.width, height: decoded.height, toRgba: async () => image };
  }

  it('reads the party cell and the floor markers through the harken glow', async () => {
    const map = await readMap(await liveFrame('third-floor-harken.jpg'));

    expect(map).not.toBeNull();
    // The readout the operator saw on screen: X: 7 Y: 24.
    expect(map!.player).toEqual({ x: 7, y: 24 });

    const of = (kind: MapIcon['kind']): string[] =>
      map!.icons.filter((icon) => icon.kind === kind).map((icon) => cell(icon.at!)).sort();
    // The same cells the clean capture of this floor carries (the tests above): a glow moves no mark.
    expect(of('harken')).toEqual(['6,24']);
    expect(of('hole')).toEqual(['1,17', '20,8']);
    // This session's chest spawns at (25,8) — the 2026-10-24 floor spawns a different set, so the
    // clean capture above is not the oracle for it; the glyph was pixel-verified on the frame.
    expect(of('chest')).toEqual(['25,8']);
    // R27b: the floor gate compares fingerprints with a small tolerance; the glow shifts a few bits.
    expect(floorKeyDistance(map!.titleKey, '0c0280000d6ff0000d7ffc0008c37000')).toBeLessThanOrEqual(8);
  });
});

/**
 * The live 第四区 capture the 4F route depends on (2026-10-31, player X: 21 Y: 1). The parser read
 * the six orchid teleport rings and **no chest**, while the canvas draws three of the 第三区 chest
 * glyphs (measured NCC 0.96–0.98 at their cells). Root cause: the icon cells were enumerated from
 * the X lattice fit, whose pitch on this translucent frame came out 35.9 and whose phase therefore
 * sits 3.1 px east of the true 36-px grid; the template search only reaches ±2 px, so every
 * template icon missed. The colour blobs (teleport, hazard) and the chevron do not use the lattice
 * phase, which is why the frame still read six rings.
 *
 * The harken is **not** visible here: this floor's harken cell is (10,23), which under this frame's
 * scroll lands at y ≈ 10 — above the map panel. The bright cross the operator saw at ~(835,535) is
 * a wall-line corner (a vertical and a horizontal cell border meeting), not the sparkle; the same
 * floor's 2026-10-24 capture draws the sparkle at (10,23). Pinning the empty set is what stops a
 * future detector from inventing one and sending the party to a wall.
 */
describe('readMap — the live 第四区 capture (2026-10-31)', () => {
  const LIVE = new URL('../testdata/nav-2026-10-31-ffxi4f-4f/', import.meta.url);

  async function liveFrame(name: string): Promise<Frame> {
    const bytes = await readFile(new URL(name, LIVE));
    const decoded = jpeg.decode(bytes, { useTArray: true });
    const image: RgbaImage = { data: decoded.data, width: decoded.width, height: decoded.height };
    return { atMs: 1_000, width: decoded.width, height: decoded.height, toRgba: async () => image };
  }

  it('reads the party cell, the six rings and the three chests the canvas draws', async () => {
    const map = await readMap(await liveFrame('fourth-floor-live.jpg'));

    expect(map).not.toBeNull();
    // The readout and the floor fingerprint the operator saw on screen, byte for byte.
    expect(map!.player).toEqual({ x: 21, y: 1 });
    expect(map!.titleKey).toBe('000000007f3ffe007ffeff00220bb600');

    const of = (kind: MapIcon['kind']): string[] =>
      map!.icons.filter((icon) => icon.kind === kind).map((icon) => cell(icon.at!)).sort();

    // The two chests the operator pointed at, plus the third the canvas draws south of the party:
    // the chest glyphs are cell-centred, so the cells are the answer a tile walk consumes.
    expect(of('chest')).toEqual(['12,3', '20,2', '21,5']);
    // The orchid rings this frame carries, including (0,3), the sixth ring the row below the
    // 2026-10-24 capture could not show (its canvas hung it below the panel).
    expect(of('teleport')).toEqual(['0,3', '12,18', '17,13', '17,15', '4,9', '7,13']);
    // See the header: the floor's harken is off-panel on this scroll; the (835,535) cross is walls.
    expect(of('harken')).toEqual([]);
  });
});

/**
 * The grid→screen transform a tile walk is aimed with (contracts §3 `origin`): exactly the inverse
 * of `findIcons`' own `toGrid`, so the cell the parser names and the cell a tap lands on are one
 * cell.
 */
describe('tileOnScreen', () => {
  /** The shape of one `map.jpg` readout: the party on (20,14), its chevron at (1213,569). */
  const map: MapState = {
    floorTitle: 'B1F',
    titleKey: '0000',
    player: { x: 20, y: 14 },
    anchor: { at: { x: 1_213, y: 569 }, cell: { x: 20, y: 14 }, kind: 'chevron' },
    icons: [],
  };

  it("puts the party's own cell back on the chevron", () => {
    expect(tileOnScreen(map, map.player)).toEqual({ x: 1_213, y: 569 });
  });

  it('steps one 36 px cell per grid step, with y inverted', () => {
    // Grid y counts upward and the screen's downward: north of the party is a smaller screen y.
    expect(tileOnScreen(map, { x: 21, y: 14 })).toEqual({ x: 1_249, y: 569 });
    expect(tileOnScreen(map, { x: 20, y: 15 })).toEqual({ x: 1_213, y: 533 });
    expect(tileOnScreen(map, { x: 18, y: 9 })).toEqual({ x: 1_141, y: 749 });
    // No anchor, no aim: a map read without one is still a map, and a tap nobody can aim is null.
    expect(tileOnScreen({ ...map, anchor: null }, map.player)).toBeNull();
  });

  it('rounds to a pixel, because the chevron is a centroid and a tap has no fractions', () => {
    const centred = { ...map, anchor: { at: { x: 1_212.7, y: 569.3 }, cell: map.player, kind: 'chevron' as const } };
    expect(tileOnScreen(centred, map.player)).toEqual({ x: 1_213, y: 569 });
  });

  it("aims the FFXI third floor's nearest chest inside the map panel", () => {
    // player 13,23; chevron (959.5,264.7); the chests are (6,17), (5,16), (9,13) and the nearest by
    // the route's Manhattan proxy is (6,17). The map panel's icon window is x 460-1710, y 140-920,
    // so an aim that leaves it means the transform, not the route, is wrong.
    const ffxi: MapState = {
      floorTitle: '',
      titleKey: '000000007f3ffe007f7efe00220ba600',
      player: { x: 13, y: 23 },
      anchor: { at: { x: 959.476, y: 264.726 }, cell: { x: 13, y: 23 }, kind: 'chevron' },
      icons: [],
    };
    const aim = tileOnScreen(ffxi, { x: 6, y: 17 })!;
    expect(aim).toEqual({ x: 707, y: 481 });
    expect(aim.x).toBeGreaterThan(460);
    expect(aim.x).toBeLessThan(1_710);
    expect(aim.y).toBeGreaterThan(140);
    expect(aim.y).toBeLessThan(920);
  });
});

/**
 * The floor-transition markers (2026-10-24): what the map draws where a party changes floor. The
 * kinds are named by glyph — the mechanic they serve is not asserted here — and every positive below
 * is also a negative on the other two floors, which is what stops a marker from being invented.
 */
describe('readMap — floor-transition markers', () => {
  const FFXI = new URL('../testdata/nav-2026-10-24-ffxi4f/', import.meta.url);

  async function frame(name: string, base = FFXI): Promise<Frame> {
    const bytes = await readFile(new URL(name, base));
    const decoded = jpeg.decode(bytes, { useTArray: true });
    const image: RgbaImage = { data: decoded.data, width: decoded.width, height: decoded.height };
    return { atMs: 1_000, width: decoded.width, height: decoded.height, toRgba: async () => image };
  }

  const of = (map: MapState, kind: MapIcon['kind']): string[] =>
    map.icons.filter((icon) => icon.kind === kind).map((icon) => cell(icon.at!)).sort();

  it('reads the two holes on the FFXI third floor and nothing else that crosses', async () => {
    const map = await readMap(await frame('third-floor.jpg'));

    // The down-arrow-over-an-oval glyph: two instances, at cell centre + (-1, +1). Measured NCC 1.00
    // and 0.98; the best score anywhere else in any committed map frame is 0.65.
    expect(of(map!, 'hole')).toEqual(['1,17', '20,8']);
    expect(of(map!, 'harken')).toEqual(['6,24']);
    expect(of(map!, 'teleport')).toEqual([]);
    expect(of(map!, 'stairs')).toEqual([]);
  });

  it('reads all five orchid rings on the FFXI fourth floor — the floor that read zero icons', async () => {
    const map = await readMap(await frame('map.jpg'));

    expect(map).not.toBeNull();
    expect(map!.player).toEqual({ x: 11, y: 23 });
    expect(of(map!, 'teleport')).toEqual(['12,18', '17,13', '17,15', '4,9', '7,13']);
    // Five rings move the party *within* the floor; the one harken is what crosses it.
    expect(of(map!, 'harken')).toEqual(['10,23']);
    // And the floor draws its own 楼梯-门 (the stairs back up), found by the same reader: the icon is
    // the way the FFXI climb works (operator rule 2026-11-03), so its presence here is the rule, not a
    // false positive.
    expect(of(map!, 'stair-door')).toEqual(['16,26']);
    expect(map!.icons).toHaveLength(7);
    expect(of(map!, 'chest')).toEqual([]);
    expect(of(map!, 'hole')).toEqual([]);
  });

  it('invents no transition marker on B1F, which draws only the staircase', async () => {
    const map = await readMap(await frame('map.jpg', new URL('../testdata/nav-1024-0213/', import.meta.url)));

    expect(of(map!, 'hole')).toEqual([]);
    expect(of(map!, 'teleport')).toEqual([]);
    expect(of(map!, 'stairs')).toEqual(['25,25']);
    expect(of(map!, 'harken')).toEqual(['20,21']);
  });

  it('aims a walk at the ring it identified: the identified cell is the cell a tap would hit', async () => {
    const map = await readMap(await frame('map.jpg'));
    const ring = map!.icons.find(
      (icon) => icon.kind === 'teleport' && icon.at !== null && icon.at.x === 12 && icon.at.y === 18,
    );
    expect(ring).toBeDefined();

    // contracts §3: a consumer converts the published cell once, with `origin` and `tileOnScreen`,
    // and hands `automoveToTile` a screen point. The ring's measured centre is (923.5, 449), so the
    // transform lands inside the glyph — identification and initiation meet at one cell.
    const aim = tileOnScreen(map!, ring!.at!)!;
    expect(aim).toEqual({ x: 925, y: 446 });
    expect(Math.abs(aim.x - 923.5)).toBeLessThanOrEqual(3);
    expect(Math.abs(aim.y - 449)).toBeLessThanOrEqual(4);
  });
});

