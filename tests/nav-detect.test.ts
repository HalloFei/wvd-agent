/**
 * nav-detect: the provisional catalogue, the pair detector and the level measure (spec §8.3-§8.5,
 * plan Task 2).
 *
 * The detector tests build a synthetic 1920x1080 frame from two blocky grayscale templates stamped
 * into a flat buffer: no recorded frame and no committed site art is used here, so the tests pin the
 * detector's arithmetic rather than the atlas's current state. The catalogue test reads the
 * committed Phase-0 bridge instead and pins exactly which sites it may return.
 */
import { describe, expect, it } from 'vitest';
import type { Point, RgbaImage } from '../src/contracts.ts';
import type { MatchTemplate } from '../src/perception/match.ts';
import { findTemplate } from '../src/perception/match.ts';
import type { PairMatch, SiteTemplate } from '../src/navigation/worldmap/contract.ts';
import { buildCatalogue } from '../src/navigation/worldmap/catalogue.ts';
import {
  detectLandmarks, detectTarget, measureFrameLevel, measureLevel, pairOffset,
} from '../src/navigation/worldmap/detect.ts';
import { MAP_STRIP, factorOf, levelForScale } from '../src/navigation/worldmap/geometry.ts';
import { siteById } from '../src/perception/worldmap-atlas.ts';
import { HAND_SITES, HAND_TO_LEVEL0, handToLevel0 } from '../src/navigation/worldmap/hand-sites.ts';

const FRAME = { width: 1_920, height: 1_080 } as const;

/** A deterministic PRNG (mulberry32): a failing fixture is reproducible from its seed. */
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

/**
 * An 8x8-block texture: enough variance to survive findTemplate's 4x box downsample and its flat
 * window rejection, and no periodic structure a shift could correlate with.
 */
function pattern(width: number, height: number, seed: number): MatchTemplate {
  const random = seeded(seed);
  const gray = new Uint8Array(width * height);
  const BLOCK = 8;
  for (let top = 0; top < height; top += BLOCK) {
    for (let left = 0; left < width; left += BLOCK) {
      const value = 24 + Math.floor(random() * 208);
      for (let y = top; y < Math.min(height, top + BLOCK); y += 1) {
        for (let x = left; x < Math.min(width, left + BLOCK); x += 1) gray[y * width + x] = value;
      }
    }
  }
  return { width, height, gray };
}

/** Bilinear resize with match.ts's arithmetic, so a stamped patch matches its template at 1.0. */
function resized(source: MatchTemplate, scale: number): MatchTemplate {
  if (scale === 1) return source;
  const width = Math.round(source.width * scale);
  const height = Math.round(source.height * scale);
  const gray = new Uint8Array(width * height);
  const scaleX = source.width / width;
  const scaleY = source.height / height;
  for (let y = 0; y < height; y += 1) {
    const sourceY = Math.min(source.height - 1, Math.max(0, (y + 0.5) * scaleY - 0.5));
    const top = Math.floor(sourceY);
    const bottom = Math.min(source.height - 1, top + 1);
    const weightY = sourceY - top;
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(source.width - 1, Math.max(0, (x + 0.5) * scaleX - 0.5));
      const left = Math.floor(sourceX);
      const right = Math.min(source.width - 1, left + 1);
      const weightX = sourceX - left;
      const upper = source.gray[top * source.width + left]! * (1 - weightX)
        + source.gray[top * source.width + right]! * weightX;
      const lower = source.gray[bottom * source.width + left]! * (1 - weightX)
        + source.gray[bottom * source.width + right]! * weightX;
      gray[y * width + x] = Math.round(upper * (1 - weightY) + lower * weightY);
    }
  }
  return { width, height, gray };
}

/** A flat mid-gray buffer the fixtures stamp into. */
function blank(): Uint8Array {
  return new Uint8Array(FRAME.width * FRAME.height).fill(128);
}

/** Paste a pattern (at a scale) with its centre at a screen point. */
function stamp(buffer: Uint8Array, source: MatchTemplate, centre: Point, scale = 1): void {
  const art = resized(source, scale);
  const left = Math.round(centre.x - art.width / 2);
  const top = Math.round(centre.y - art.height / 2);
  for (let y = 0; y < art.height; y += 1) {
    for (let x = 0; x < art.width; x += 1) {
      buffer[(top + y) * FRAME.width + left + x] = art.gray[y * art.width + x]!;
    }
  }
}

/** The luma buffer as the RGBA frame the detector takes. */
function frameOf(gray: Uint8Array): RgbaImage {
  const data = new Uint8Array(gray.length * 4);
  for (let index = 0; index < gray.length; index += 1) {
    const offset = index * 4;
    const value = gray[index]!;
    data[offset] = value;
    data[offset + 1] = value;
    data[offset + 2] = value;
    data[offset + 3] = 255;
  }
  return { data, width: FRAME.width, height: FRAME.height };
}

/** The same texture with a fraction of its pixels flattened toward the mean: a controlled score. */
function faded(source: MatchTemplate, fraction: number, seed: number): MatchTemplate {
  const gray = Uint8Array.from(source.gray);
  const mean = Math.round(gray.reduce((sum, value) => sum + value, 0) / gray.length);
  const random = seeded(seed);
  const count = Math.floor(gray.length * fraction);
  const chosen = new Set<number>();
  while (chosen.size < count) chosen.add(Math.floor(random() * gray.length));
  for (const index of chosen) gray[index] = mean;
  return { width: source.width, height: source.height, gray };
}

function pairOf(found: PairMatch | null): PairMatch {
  if (found === null) throw new Error('expected the detector to return a pair');
  return found;
}

const NAME = pattern(150, 50, 1);
const ICON = pattern(100, 100, 2);
const OTHER_NAME = pattern(150, 50, 3);

/**
 * A synthetic site whose name art is screen-fixed: its pair offset is iconAtlas - nameAtlas at
 * every level. Delta = (120, -140), so at level 1 the icon's expected centre is 120 px right and
 * 140 px above the name's.
 */
function fixedTarget(overrides: Partial<SiteTemplate> = {}): SiteTemplate {
  return {
    id: 'synthetic-village',
    label: '合成村',
    kind: 'village',
    iconAtlas: { x: 700, y: 500 },
    nameAtlas: { x: 580, y: 640 },
    icon: ICON,
    name: NAME,
    iconScaleAtLevel0: 1,
    nameScaleMode: 'fixed',
    nameScaleAtLevel0: 1,
    entry: 'town',
    tapLevel: 1,
    ...overrides,
  };
}

/**
 * A synthetic site whose name art scales with the ladder: Delta = (50, -100), so at level 1 the
 * offset is 1.52 * delta = (76, -152).
 */
function scaledTarget(): SiteTemplate {
  return fixedTarget({
    id: 'synthetic-scaled',
    iconAtlas: { x: 700, y: 500 },
    nameAtlas: { x: 650, y: 600 },
    nameScaleMode: 'scales',
  });
}

/** The fixed-art fixture: name centre (760,500), level-1 icon centre (880,360). */
function fixedFrame(): RgbaImage {
  const buffer = blank();
  stamp(buffer, NAME, { x: 760, y: 500 });
  stamp(buffer, ICON, { x: 880, y: 360 }, factorOf(1));
  return frameOf(buffer);
}

describe('the provisional catalogue bridge', () => {
  it('returns every world-map site with hand-frame positions and templates', () => {
    const catalogue = buildCatalogue();
    const ids = ['ancient-shrine', 'black-plum-pavilion', 'city-port', 'city-royal', 'ffxi-gcn',
      'guard-fortress', 'red-sand-bastion', 'varian-plain', 'vnh'];
    expect([...catalogue.keys()].sort()).toEqual(ids);

    for (const id of ids) {
      const entry = catalogue.get(id);
      expect(entry).toBeDefined();
      if (entry === undefined) continue;
      const hand = HAND_SITES.find((item) => item.id === id);
      expect(hand).toBeDefined();
      if (hand === undefined) continue;
      expect(entry.id).toBe(id);
      expect(entry.label.length).toBeGreaterThan(0);
      expect(entry.entry).toBe(id === 'ffxi-gcn' ? 'dungeon-select' : 'town');
      expect(entry.tapLevel).toBe(2);
      expect(entry.icon.gray.length).toBe(entry.icon.width * entry.icon.height);
      expect(entry.name.gray.length).toBe(entry.name.width * entry.name.height);
      expect(entry.nameScaleMode).toBe('fixed');
      // All eight committed banners (and the live FFXI label) are screen-size art at 1.0.
      expect(entry.nameScaleAtLevel0).toBe(1);
      expect(entry.pairOffsetMode).toBe('scales');
      expect(entry.siteRadiusAtLevel0).toBeCloseTo(40.9375, 4);
      const site = siteById(id);
      expect(site).not.toBeNull();
      expect(entry.kind).toBe(site?.kind);
      expect(entry.iconAtlas).toEqual(handToLevel0(hand.icon));
      expect(entry.nameAtlas).toEqual(handToLevel0(hand.name));
    }

    // The hand atlas is the authority: 2108x1988 hand px -> 0.625 level-0 units per hand px.
    expect(HAND_TO_LEVEL0).toBe(0.625);
    // ffxi-gcn/vnh use level-2 captures, city-royal the legacy crop, the other six the hand crop.
    expect(catalogue.get('ffxi-gcn')?.iconScaleAtLevel0).toBeCloseTo(1 / 2.4, 10);
    expect(catalogue.get('vnh')?.iconScaleAtLevel0).toBeCloseTo(1 / 2.4, 10);
    expect(catalogue.get('city-royal')?.iconScaleAtLevel0).toBe(0.45);
    // city-port also has a legacy icon; the remaining five use the hand-atlas crop.
    expect(catalogue.get('city-port')?.iconScaleAtLevel0).toBe(0.45);
    for (const id of ['ancient-shrine', 'black-plum-pavilion', 'guard-fortress',
      'red-sand-bastion', 'varian-plain']) {
      expect(catalogue.get(id)?.iconScaleAtLevel0).toBeCloseTo(0.625, 10);
    }
    expect(catalogue.has('city-port')).toBe(true);
  });
});

describe('pairOffset', () => {
  it('keeps a fixed name art geometry at every level', () => {
    expect(pairOffset(fixedTarget(), 0)).toEqual({ x: 120, y: -140 });
    expect(pairOffset(fixedTarget(), 1)).toEqual({ x: 120, y: -140 });
    expect(pairOffset(fixedTarget(), 2)).toEqual({ x: 120, y: -140 });
  });

  it('scales the offset with the ladder for scaled name art', () => {
    expect(pairOffset(scaledTarget(), 0)).toEqual({ x: 50, y: -100 });
    expect(pairOffset(scaledTarget(), 1)).toEqual({ x: 76, y: -152 });
    expect(pairOffset(scaledTarget(), 2)).toEqual({ x: 120, y: -240 });
  });
});

describe('measureFrameLevel', () => {
  it('measures each rung from the icon scale alone, with no level hint', () => {
    const target = fixedTarget();
    for (const level of [0, 1, 2] as const) {
      const buffer = blank();
      stamp(buffer, NAME, { x: 760, y: 500 });
      stamp(buffer, ICON, { x: 880, y: 360 }, factorOf(level));

      // The whole-strip scan finds the site's icon and names the rung its scale measures (§8.5).
      expect(measureFrameLevel(frameOf(buffer), [target])).toBe(level);
    }
  });

  it('measures from another catalogue site when the target is not in the frame', () => {
    const other = fixedTarget({
      id: 'synthetic-other',
      icon: pattern(90, 90, 4),
      iconAtlas: { x: 200, y: 700 },
      nameAtlas: { x: 150, y: 760 },
    });
    const buffer = blank();
    stamp(buffer, other.icon, { x: 700, y: 600 }, factorOf(2));

    // The target's own templates are absent: the frame's level is still measured, which is what lets
    // SEEK pose from a landmark instead of failing "level unmeasured" before the first drag.
    expect(measureFrameLevel(frameOf(buffer), [fixedTarget(), other])).toBe(2);
  });

  it('returns null when no site icon is measurable, never a guess', () => {
    const buffer = blank();
    stamp(buffer, NAME, { x: 760, y: 500 });
    expect(measureFrameLevel(frameOf(buffer), [fixedTarget()])).toBeNull();
  });
});

describe('detectLandmarks', () => {
  const other = fixedTarget({
    id: 'synthetic-other',
    icon: pattern(90, 90, 4),
    iconAtlas: { x: 200, y: 700 },
    nameAtlas: { x: 150, y: 760 },
  });

  function landmarkFrame(): RgbaImage {
    const buffer = blank();
    stamp(buffer, NAME, { x: 760, y: 500 });
    stamp(buffer, ICON, { x: 880, y: 360 }, factorOf(1));
    stamp(buffer, other.icon, { x: 700, y: 600 }, factorOf(1));
    return frameOf(buffer);
  }

  it('returns every catalogue icon the frame shows at that level, with its atlas anchor', () => {
    const landmarks = detectLandmarks(landmarkFrame(), [fixedTarget(), other], 1);
    expect(landmarks.map((landmark) => landmark.id).sort()).toEqual(['synthetic-other', 'synthetic-village']);

    const found = landmarks.find((landmark) => landmark.id === 'synthetic-other');
    expect(found).toBeDefined();
    if (found === undefined) return;
    // The landmark carries the pose's two halves: where it is on the atlas and where it was seen.
    expect(found.atlas).toEqual(other.iconAtlas);
    expect(Math.abs(found.at.x - 700)).toBeLessThanOrEqual(3);
    expect(Math.abs(found.at.y - 600)).toBeLessThanOrEqual(3);
    expect(found.score).toBeGreaterThan(0.9);
    expect(found.level).toBe(1);
  });

  it('returns nothing at a level the frame is not drawn at', () => {
    expect(detectLandmarks(landmarkFrame(), [fixedTarget(), other], 0)).toEqual([]);
  });
});

describe('detectTarget', () => {
  it('finds a fixed-art pair at level 1, taps the icon and measures the level', () => {
    const target = fixedTarget();
    const pair = pairOf(detectTarget(fixedFrame(), target));

    expect(pair.name).not.toBeNull();
    expect(pair.icon).not.toBeNull();
    expect(pair.name?.score).toBeGreaterThan(0.99);
    expect(pair.icon?.score).toBeGreaterThan(0.99);
    // The level-1 icon is 1.52x the level-0 size; the search must report that scale.
    expect(pair.icon?.scale).toBeCloseTo(factorOf(1), 6);

    // tapPoint is the icon's own centre (no tapOffset): the measured icon centre, not the name's.
    expect(Math.abs((pair.tapPoint?.x ?? Number.NaN) - 880)).toBeLessThanOrEqual(4);
    expect(Math.abs((pair.tapPoint?.y ?? Number.NaN) - 360)).toBeLessThanOrEqual(4);
    // Both components score above 0.99, so the design's raw value min + 0.1 * max is above 1 and the
    // cap is what ships: confidence never exceeds 1, whatever the two scores are.
    const iconScore = pair.icon?.score ?? Number.NaN;
    const nameScore = pair.name?.score ?? Number.NaN;
    const raw = Math.min(iconScore, nameScore) + 0.1 * Math.max(iconScore, nameScore);
    expect(raw).toBeGreaterThan(1);
    expect(pair.confidence).toBe(1);
    expect(pair.level).toBe(1);
    expect(measureLevel(pair, target)).toBe(1);
  });

  /**
   * The plan's component-floor case (plan Task 2 Step 1; spec §8.4's "a test pins the floor case"):
   * confidence >= 0.85 when the components sit at their floors, icon 0.82 and name 0.80.
   *
   * The exact 0.80-name half of that case is unreachable through this detector, and the brief's
   * 0.82/0.80 pair is therefore not testable as written: the name gate is the floor plus the 0.04
   * headroom — 0.84, because findTemplate returns no second-best margin to spend (§8.4 step 1, and
   * detect.ts's NAME_FLOOR + NAME_HEADROOM) — so a name scoring 0.80 is rejected before a pair or a
   * confidence exists. The reachable worst case is a name just above the 0.84 gate with the icon
   * faded to about 0.82 (ICON_FLOOR). This test builds exactly that frame and pins the formula on
   * the scores the detector actually reported, so a different formula (a floor, a weighted mean, a
   * product) fails here rather than sliding through on ">= 0.85".
   */
  it('keeps confidence >= 0.85 at the reachable component floors', () => {
    const target = fixedTarget();
    // The name is faded just past the 0.84 gate (raw 0.845); the icon is faded to about 0.82
    // (raw 0.826, above ICON_FLOOR = 0.82). That is the worst pair this detector can confirm.
    const weakName = faded(NAME, 0.285, 12);
    const weakIcon = faded(ICON, 0.49, 13);
    const buffer = blank();
    stamp(buffer, weakName, { x: 760, y: 500 });
    stamp(buffer, weakIcon, { x: 880, y: 360 }, factorOf(1));

    const pair = pairOf(detectTarget(frameOf(buffer), target));
    const iconScore = pair.icon?.score ?? Number.NaN;
    const nameScore = pair.name?.score ?? Number.NaN;

    // The fixture is inside the reachable floor band, not merely above it: the name clears the
    // absolute 0.84 gate and the icon clears ICON_FLOOR = 0.82, both only just.
    expect(nameScore).toBeGreaterThanOrEqual(0.84);
    expect(nameScore).toBeLessThan(0.86);
    expect(iconScore).toBeGreaterThanOrEqual(0.82);
    expect(iconScore).toBeLessThan(0.84);

    // The design's formula on the *returned* scores: min + 0.1 * max, uncapped here because both are
    // under 0.9. Reading the scores from the PairMatch (never hardcoding them) is what pins the
    // arithmetic: any other combination of the same two numbers drifts off this value.
    const expected = Math.min(iconScore, nameScore) + 0.1 * Math.max(iconScore, nameScore);
    expect(expected).toBeLessThan(1);
    expect(pair.confidence).toBeCloseTo(expected, 10);
    expect(pair.confidence).toBeGreaterThanOrEqual(0.85);

    // A floor-scoring pair is still a real detection: the icon scale is measured and the pair names
    // level 1, so the floors do not buy the confidence by discarding the level.
    expect(pair.level).toBe(1);
    expect(pair.name).not.toBeNull();
    expect(pair.icon).not.toBeNull();
  });

  it('rejects an icon whose score is below the 0.82 floor', () => {
    const target = fixedTarget();
    const buffer = blank();
    stamp(buffer, faded(NAME, 0.285, 12), { x: 760, y: 500 });
    stamp(buffer, faded(ICON, 0.51, 13), { x: 880, y: 360 }, factorOf(1));
    const image = frameOf(buffer);

    // The floor is pinned from below too, not only from the accepted side: this icon scores inside
    // [0.80, 0.82) — above the name floor's sample and below ICON_FLOOR — so a pair here would mean
    // the icon floor had slipped to the name floor. The name itself still clears its own gate.
    const raw = findTemplate(image, MAP_STRIP, ICON, {
      scales: [0.96, 0.98, 1.0, 1.02, 1.04].map((item) => factorOf(1) * item),
      minScore: 0,
    });
    expect(raw).not.toBeNull();
    expect(raw?.score ?? 0).toBeGreaterThanOrEqual(0.8);
    expect(raw?.score ?? 0).toBeLessThan(0.82);

    expect(detectTarget(image, target)).toBeNull();
  });

  it('finds a scaled-art pair at level 1 and measures the level', () => {
    const target = scaledTarget();
    const buffer = blank();
    stamp(buffer, NAME, { x: 760, y: 500 }, factorOf(1));
    stamp(buffer, ICON, { x: 836, y: 348 }, factorOf(1));

    const pair = pairOf(detectTarget(frameOf(buffer), target));
    expect(pair.name?.score).toBeGreaterThan(0.99);
    expect(pair.icon?.score).toBeGreaterThan(0.99);
    expect(Math.abs((pair.tapPoint?.x ?? Number.NaN) - 836)).toBeLessThanOrEqual(4);
    expect(Math.abs((pair.tapPoint?.y ?? Number.NaN) - 348)).toBeLessThanOrEqual(4);
    expect(pair.level).toBe(1);
    expect(measureLevel(pair, target)).toBe(1);
  });

  it('measures level 2 from a 2.4x icon when no level is hinted', () => {
    const target = fixedTarget();
    const buffer = blank();
    stamp(buffer, NAME, { x: 760, y: 500 });
    stamp(buffer, ICON, { x: 880, y: 360 }, factorOf(2));

    const pair = pairOf(detectTarget(frameOf(buffer), target));
    expect(pair.level).toBe(2);
    expect(pair.icon?.scale).toBeCloseTo(factorOf(2), 6);
    expect(measureLevel(pair, target)).toBe(2);
  });

  it('uses the site circle radius as the icon-search window and taps the icon centre', () => {
    const target = fixedTarget({ siteRadiusAtLevel0: 80 });
    const buffer = blank();
    stamp(buffer, NAME, { x: 760, y: 500 });
    // 90 px from the expected icon centre: outside the legacy 60 px window, inside the circle.
    stamp(buffer, ICON, { x: 970, y: 360 }, factorOf(1));
    const pair = pairOf(detectTarget(frameOf(buffer), target));
    expect(pair.tapPoint).toBeDefined();
    expect(Math.abs((pair.tapPoint?.x ?? Number.NaN) - 970)).toBeLessThanOrEqual(1);
    expect(Math.abs((pair.tapPoint?.y ?? Number.NaN) - 360)).toBeLessThanOrEqual(1);
  });

  it('returns null when the name is present but the icon is absent', () => {
    const buffer = blank();
    stamp(buffer, NAME, { x: 760, y: 500 });
    expect(detectTarget(frameOf(buffer), fixedTarget())).toBeNull();
  });

  it('returns null for an icon without a title: no icon-only detection in this task', () => {
    const buffer = blank();
    stamp(buffer, ICON, { x: 880, y: 360 }, factorOf(1));
    expect(detectTarget(frameOf(buffer), fixedTarget())).toBeNull();
  });

  it('does not accept a wrong-site banner as the target name', () => {
    const buffer = blank();
    stamp(buffer, OTHER_NAME, { x: 760, y: 500 });
    stamp(buffer, ICON, { x: 880, y: 360 }, factorOf(1));
    expect(detectTarget(frameOf(buffer), fixedTarget())).toBeNull();
  });

  it('names level 1 at the inclusive +4% edge and still rejects a between-rung scale', () => {
    // The measured scale sits exactly on level 1's +4 % edge; the top edge is part of the band, so
    // the icon names level 1. The recorded animation scale (1.8) is between rungs and still null.
    const target = fixedTarget();
    const buffer = blank();
    stamp(buffer, NAME, { x: 760, y: 500 });
    stamp(buffer, ICON, { x: 880, y: 360 }, factorOf(1) * 1.04);

    const pair = pairOf(detectTarget(frameOf(buffer), target, { levelHint: 1 }));
    expect(pair.icon).not.toBeNull();
    expect(pair.name).not.toBeNull();
    expect(pair.level).toBe(1);
    expect(measureLevel(pair, target)).toBe(1);
    expect(levelForScale(1.8)).toBeNull();
  });

  it('rejects a name score that clears the floor but not floor + 0.04', () => {
    const target = fixedTarget();
    const weak = faded(NAME, 1 / 3, 11);
    const buffer = blank();
    stamp(buffer, weak, { x: 760, y: 500 });
    stamp(buffer, ICON, { x: 880, y: 360 }, factorOf(1));
    const image = frameOf(buffer);

    // findTemplate returns one score, not a second-best margin. Pin the fixture inside the gap the
    // detector rejects: above the 0.80 floor, below 0.80 + 0.04.
    const raw = findTemplate(image, MAP_STRIP, target.name, { scales: [1], minScore: 0.8 });
    expect(raw).not.toBeNull();
    expect(raw?.score ?? 0).toBeGreaterThanOrEqual(0.8);
    expect(raw?.score ?? 0).toBeLessThan(0.84);

    expect(detectTarget(image, target)).toBeNull();
  });
});
