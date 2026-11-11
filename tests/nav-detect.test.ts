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
import { detectTarget, measureLevel, pairOffset } from '../src/navigation/worldmap/detect.ts';
import { MAP_STRIP, factorOf } from '../src/navigation/worldmap/geometry.ts';
import { LABEL_ANCHORS, siteById } from '../src/perception/worldmap-atlas.ts';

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
  it('returns exactly the sites with both an icon and a name source', () => {
    const catalogue = buildCatalogue();
    expect([...catalogue.keys()].sort()).toEqual(['city-port', 'city-royal', 'vnh']);

    for (const id of ['vnh', 'city-royal', 'city-port']) {
      const entry = catalogue.get(id);
      expect(entry).toBeDefined();
      if (entry === undefined) continue;
      expect(entry.id).toBe(id);
      expect(entry.label.length).toBeGreaterThan(0);
      expect(entry.entry).toBe('town');
      expect(entry.tapLevel).toBe(1);
      expect(entry.icon.gray.length).toBe(entry.icon.width * entry.icon.height);
      expect(entry.name.gray.length).toBe(entry.name.width * entry.name.height);
      expect(entry.nameScaleMode).toBe('fixed');
      expect(entry.nameScaleAtLevel0).toBe(1);
      const site = siteById(id);
      expect(site).not.toBeNull();
      expect(entry.kind).toBe(site?.kind);
      expect(entry.iconAtlas).toEqual({ x: site?.x, y: site?.y });
      // Every one of the three has a committed label banner; the banner's centre is half its art
      // below/right of its atlas top-left.
      const anchor = LABEL_ANCHORS.find((item) => item.id === id);
      expect(anchor).toBeDefined();
      if (anchor !== undefined) {
        expect(entry.nameAtlas).toEqual({
          x: anchor.at.x + anchor.template.width / 2,
          y: anchor.at.y + anchor.template.height / 2,
        });
        expect(entry.name.width).toBe(anchor.template.width);
        expect(entry.name.height).toBe(anchor.template.height);
      }
    }

    // The two legacy entries carry the 0.45 max-out icon scale; vnh's icon is its level-1 capture,
    // which matches at 1.0 on that level and therefore at 1/1.52 of level 0.
    expect(catalogue.get('vnh')?.iconScaleAtLevel0).toBeCloseTo(1 / 1.52, 10);
    expect(catalogue.get('city-royal')?.iconScaleAtLevel0).toBe(0.45);
    expect(catalogue.get('city-port')?.iconScaleAtLevel0).toBe(0.45);

    // Data gap, not an oversight: ffxi-gcn's icon capture is committed, but its label is culled at
    // max zoom-out and no committed name template exists, so the bridge cannot pair it. A title is
    // required for a tap; the atlas-native build returns the site once its name is captured.
    expect(catalogue.has('ffxi-gcn')).toBe(false);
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
    expect(pair.confidence).toBeGreaterThanOrEqual(0.85);
    expect(pair.level).toBe(1);
    expect(measureLevel(pair, target)).toBe(1);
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

  it('applies the site tap offset to the icon centre', () => {
    const target = fixedTarget({ tapOffset: { x: 3, y: -4 } });
    const pair = pairOf(detectTarget(fixedFrame(), target));
    expect(Math.abs((pair.tapPoint?.x ?? Number.NaN) - 883)).toBeLessThanOrEqual(1);
    expect(Math.abs((pair.tapPoint?.y ?? Number.NaN) - 356)).toBeLessThanOrEqual(1);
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

  it('returns the pair but a null level when the icon scale lands outside the ladder bands', () => {
    // The measured scale sits exactly on level 1's +4 % edge; levelForScale's inclusive band misses
    // it by floating point, so the icon is still confirmed but names no level (§8.5: never guess).
    const target = fixedTarget();
    const buffer = blank();
    stamp(buffer, NAME, { x: 760, y: 500 });
    stamp(buffer, ICON, { x: 880, y: 360 }, factorOf(1) * 1.04);

    const pair = pairOf(detectTarget(frameOf(buffer), target, { levelHint: 1 }));
    expect(pair.icon).not.toBeNull();
    expect(pair.name).not.toBeNull();
    expect(pair.level).toBeNull();
    expect(measureLevel(pair, target)).toBeNull();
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
