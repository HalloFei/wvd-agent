/**
 * nav-geometry: the one coordinate convention (spec §10, plan Task 1).
 *
 * Every assertion here is an invariant a later task imports: atlas <-> screen at all three measured
 * zoom levels (G1), the pose origin and the view centre (G2), the q/P conversion and its
 * zoom-centre invariance (G3), the reachable q window (which is not the P window above level 0), the
 * §9.3 projection to the tap level, and the two client rectangles (§7.4).
 */
import { describe, expect, it } from 'vitest';
import type { Point } from '../src/contracts.ts';
import type { Pose } from '../src/navigation/worldmap/contract.ts';
import {
  MAP_STRIP,
  SCREEN_CENTRE,
  STRIP_CENTRE,
  ZOOM_KEYS,
  ZOOM_LADDER,
  atlasOf,
  clampQAtLevel,
  factorOf,
  levelForScale,
  originFromQ,
  parchmentRect,
  projectionAtLevel,
  qFromOrigin,
  screenOf,
  tapAreaRect,
  viewCentreAtlas,
} from '../src/navigation/worldmap/geometry.ts';

const LEVELS = [0, 1, 2] as const;

/** The max-out stitch's content bounds: the map is 1360x1496 atlas px (worldmap-atlas.ts). */
const STITCH = { width: 1360, height: 1496 } as const;
/** The full hand-built atlas: 2108x1988 content px (§3.3, §13). */
const FULL = { width: 2108, height: 1988 } as const;

/** A deterministic PRNG (mulberry32): a failing round-trip is reproducible from its seed. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function poseAt(origin: Point, level: 0 | 1 | 2): Pose {
  return { origin, level, factor: factorOf(level), score: 1, by: 'landmark' };
}

describe('the constants', () => {
  it('pins the single convention', () => {
    expect(MAP_STRIP).toEqual({ x: 480, y: 0, width: 960, height: 1080 });
    // C: the strip's half-size, the vector the q conversion subtracts.
    expect(STRIP_CENTRE).toEqual({ x: 480, y: 540 });
    // The same point in client space: the view centre.
    expect(SCREEN_CENTRE).toEqual({ x: 960, y: 540 });
    // Three levels, 0 = max out and 2 = max in: the frames' 1.96 is an animation frame, not a level.
    expect(ZOOM_LADDER).toEqual([1, 1.52, 2.4]);
    expect(ZOOM_KEYS).toEqual({ in: 0x12, out: 0x10 });
    expect(LEVELS.map((level) => factorOf(level))).toEqual([1, 1.52, 2.4]);
  });
});

describe('levelForScale', () => {
  it('snaps a measured level-0 factor onto the ladder inside the ±4 % band only', () => {
    for (const level of LEVELS) {
      expect(levelForScale(factorOf(level))).toBe(level);
      expect(levelForScale(factorOf(level) * 1.02)).toBe(level);
      expect(levelForScale(factorOf(level) * 0.98)).toBe(level);
    }
    // Between two rungs, outside both bands: unmeasured, never guessed.
    expect(levelForScale(1.1)).toBeNull();
    expect(levelForScale(1.74)).toBeNull();
    // The recorded 1.96 animation frame sits between the last two rungs: it names no level.
    expect(levelForScale(1.96)).toBeNull();
    expect(levelForScale(0)).toBeNull();
  });
});

describe('G1 — atlas <-> screen (spec §10.2)', () => {
  it('round-trips every level and random origins inside the stitch content', () => {
    const random = seeded(20261112);
    for (const level of LEVELS) {
      for (let i = 0; i < 32; i += 1) {
        const pose = poseAt({ x: random() * STITCH.width, y: random() * STITCH.height }, level);
        const atlas = { x: random() * STITCH.width, y: random() * STITCH.height };
        const back = atlasOf(screenOf(atlas, pose), pose);
        expect(Math.abs(back.x - atlas.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(back.y - atlas.y)).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('G2 — the pose origin and the view centre', () => {
  it('draws the origin at the strip top-left, (480, 0)', () => {
    const pose = poseAt({ x: 123.4, y: 456.7 }, 1);
    const corner = screenOf(pose.origin, pose);
    expect(corner.x).toBeCloseTo(480, 9);
    expect(corner.y).toBeCloseTo(0, 9);
  });

  it('draws the view centre at (960, 540)', () => {
    for (const level of LEVELS) {
      const pose = poseAt({ x: 123.4, y: 456.7 }, level);
      const centre = screenOf(viewCentreAtlas(pose), pose);
      expect(centre.x).toBeCloseTo(960, 9);
      expect(centre.y).toBeCloseTo(540, 9);
      // The same atlas point the inverse conversion reports for the client centre.
      const inverse = atlasOf(SCREEN_CENTRE, pose);
      expect(viewCentreAtlas(pose).x).toBeCloseTo(inverse.x, 9);
      expect(viewCentreAtlas(pose).y).toBeCloseTo(inverse.y, 9);
    }
  });

  it('shows P + C at level 0 (C, not the client centre, is the offset)', () => {
    expect(viewCentreAtlas(poseAt({ x: 100, y: 200 }, 0))).toEqual({ x: 580, y: 740 });
  });
});

describe('G3 — the q / P conversion', () => {
  it('round-trips q and P within 1 px for all three factors', () => {
    const random = seeded(7);
    for (const level of LEVELS) {
      const factor = factorOf(level);
      for (let i = 0; i < 16; i += 1) {
        const origin = { x: random() * STITCH.width, y: random() * STITCH.height };
        const originBack = originFromQ(qFromOrigin(origin, factor), factor);
        expect(Math.abs(originBack.x - origin.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(originBack.y - origin.y)).toBeLessThanOrEqual(1);

        const q = { x: random() * FULL.width, y: random() * FULL.height };
        const qBack = qFromOrigin(originFromQ(q, factor), factor);
        expect(Math.abs(qBack.x - q.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(qBack.y - q.y)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('keeps the view centre invariant under a zoom about the centre', () => {
    const q = { x: 228, y: 0 };
    // The atlas point at the view centre depends on q and C only, never on the factor.
    const centre = { x: q.x + 480, y: q.y + 540 };
    for (const level of LEVELS) {
      const shown = viewCentreAtlas(poseAt(originFromQ(q, factorOf(level)), level));
      expect(shown.x).toBeCloseTo(centre.x, 9);
      expect(shown.y).toBeCloseTo(centre.y, 9);
    }
  });

  it('agrees with the §9.3 p1 projection for every level', () => {
    const q = { x: 228, y: 0 };
    const atlas = { x: 708, y: 365 };
    for (const level of LEVELS) {
      const projected = projectionAtLevel(atlas, q, level);
      const through = screenOf(atlas, poseAt(originFromQ(q, factorOf(level)), level));
      expect(through.x).toBeCloseTo(projected.x, 6);
      expect(through.y).toBeCloseTo(projected.y, 6);
    }
  });
});

describe('clampQAtLevel — the reachable q window', () => {
  it('is the measured max-out window at level 0 on the stitch content', () => {
    expect(clampQAtLevel({ x: 10_000, y: 10_000 }, STITCH, 0)).toEqual({ x: 400, y: 416 });
    expect(clampQAtLevel({ x: -1, y: -1 }, STITCH, 0)).toEqual({ x: 0, y: 0 });
    expect(clampQAtLevel({ x: 200, y: 300 }, STITCH, 0)).toEqual({ x: 200, y: 300 });
  });

  it('is the P window at level 0 on the full content', () => {
    expect(clampQAtLevel({ x: 10_000, y: 10_000 }, FULL, 0)).toEqual({ x: 1148, y: 908 });
    expect(clampQAtLevel({ x: -1, y: -1 }, FULL, 0)).toEqual({ x: 0, y: 0 });
  });

  it('shifts by -C(1 - 1/f) above level 0: the q window, not the P window', () => {
    // Level 2 (f = 2.4, max in): C(1 - 1/f) = (280, 315), so [0, W - 960/f] x [0, H - 1080/f] =
    // [0,1708]x[0,1538] becomes [-280, 1428] x [-315, 1223].
    const high = clampQAtLevel({ x: 10_000, y: 10_000 }, FULL, 2);
    expect(high.x).toBe(1428);
    expect(high.y).toBe(1223);
    const low = clampQAtLevel({ x: -10_000, y: -10_000 }, FULL, 2);
    expect(low.x).toBeCloseTo(-280, 9);
    expect(low.y).toBeCloseTo(-315, 9);
    // A q inside the window passes through unchanged (the §9.3 placement q is one of them).
    expect(clampQAtLevel({ x: 228, y: 0 }, FULL, 2)).toEqual({ x: 228, y: 0 });
  });

  it('admits exactly the P window once converted, at every level', () => {
    // The defining property: P = q + C(1 - 1/f) must lie in [0, W - 960/f] x [0, H - 1080/f].
    for (const level of LEVELS) {
      const factor = factorOf(level);
      const topLeft = originFromQ(clampQAtLevel({ x: -1e6, y: -1e6 }, FULL, level), factor);
      expect(topLeft.x).toBeCloseTo(0, 9);
      expect(topLeft.y).toBeCloseTo(0, 9);
      const bottomRight = originFromQ(clampQAtLevel({ x: 1e6, y: 1e6 }, FULL, level), factor);
      expect(bottomRight.x).toBeCloseTo(FULL.width - MAP_STRIP.width / factor, 9);
      expect(bottomRight.y).toBeCloseTo(FULL.height - MAP_STRIP.height / factor, 9);
    }
  });

  it('never inverts a window narrower than the viewport', () => {
    expect(clampQAtLevel({ x: 10, y: 10 }, { width: 800, height: 900 }, 0)).toEqual({ x: 0, y: 0 });
    // At level 2 that content is wider than the 400x450 viewport, so a real window remains.
    expect(clampQAtLevel({ x: 10, y: 10 }, { width: 800, height: 900 }, 2)).toEqual({ x: 10, y: 10 });
    // Narrower than the viewport even at max zoom: the window degenerates at its minimum.
    const degenerate = clampQAtLevel({ x: -10_000, y: -10_000 }, { width: 300, height: 300 }, 2);
    expect(degenerate.x).toBeCloseTo(-280, 9);
    expect(degenerate.y).toBeCloseTo(-315, 9);
  });
});

describe('projectionAtLevel — the tap-level projection', () => {
  it('reproduces the §9.9 worked example, (960, 274)', () => {
    const p1 = projectionAtLevel({ x: 708, y: 365 }, { x: 228, y: 0 }, 1);
    expect(p1.x).toBeCloseTo(960, 9);
    expect(p1.y).toBeCloseTo(274, 9);
    const area = tapAreaRect();
    expect(p1.x).toBeGreaterThanOrEqual(area.x);
    expect(p1.x).toBeLessThanOrEqual(area.x + area.width);
    expect(p1.y).toBeGreaterThanOrEqual(area.y);
    expect(p1.y).toBeLessThanOrEqual(area.y + area.height);
  });
});

describe('the client rectangles (§7.4)', () => {
  const stripRight = MAP_STRIP.x + MAP_STRIP.width;
  const stripBottom = MAP_STRIP.y + MAP_STRIP.height;

  it('keeps the tap area inside the strip, clear of the pillars and the bottom band', () => {
    const area = tapAreaRect();
    expect(area).toEqual({ x: 500, y: 40, width: 920, height: 860 });
    expect(area.x).toBeGreaterThanOrEqual(MAP_STRIP.x);
    expect(area.y).toBeGreaterThanOrEqual(MAP_STRIP.y);
    expect(area.x + area.width).toBeLessThanOrEqual(stripRight);
    // The bottom legend band carries the zoom controls and their labels.
    expect(area.y + area.height).toBeLessThanOrEqual(stripBottom - 100);
    expect(SCREEN_CENTRE.x).toBeGreaterThanOrEqual(area.x);
    expect(SCREEN_CENTRE.x).toBeLessThanOrEqual(area.x + area.width);
    expect(SCREEN_CENTRE.y).toBeGreaterThanOrEqual(area.y);
    expect(SCREEN_CENTRE.y).toBeLessThanOrEqual(area.y + area.height);
  });

  it('insets the strip by 40 px for drag endpoints', () => {
    const parchment = parchmentRect();
    expect(parchment).toEqual({ x: 520, y: 40, width: 880, height: 1000 });
    expect(parchment.x).toBeGreaterThanOrEqual(MAP_STRIP.x);
    expect(parchment.y).toBeGreaterThanOrEqual(MAP_STRIP.y);
    expect(parchment.x + parchment.width).toBeLessThanOrEqual(stripRight);
    expect(parchment.y + parchment.height).toBeLessThanOrEqual(stripBottom);
    // A drag needs room on both axes: the parchment is the strip inset by 40 px.
    expect(parchment.width).toBe(MAP_STRIP.width - 80);
    expect(parchment.height).toBe(MAP_STRIP.height - 80);
  });
});
