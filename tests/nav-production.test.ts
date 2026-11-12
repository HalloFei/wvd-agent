/**
 * nav-production: the session's real detect+pose branch (spec §8.4-§8.5, §9.2; final-fix C1/C2).
 *
 * Every test here runs with **no `perceive` seam**: the session captures a real 1920x1080 synthetic
 * frame, decodes it, and runs the production detector and the session's own geometry. That is the
 * branch the fake-perceive suite in nav-session.test.ts cannot see — the level is read off the
 * frame's icon scale, not handed in by the test.
 *
 * The fake game draws its map the way the measured client does: the icon at
 * `screen(a) = stripOrigin + factor(L) * (a - P)` (geometry §10.2) and the fixed-size name banner at
 * the pair's own screen-space offset (`nameScaleMode: 'fixed'`). A key changes its zoom rung; a drag
 * moves its level-0 offset q; a tap near the icon leaves the map.
 */
import { describe, expect, it } from 'vitest';
import type { ActionResult, Actuator, Frame, Observation, Point, RgbaImage } from '../src/contracts.ts';
import type { Pose, SessionState, SiteTemplate } from '../src/navigation/worldmap/contract.ts';
import type { MatchTemplate } from '../src/perception/match.ts';
import { buildCatalogue } from '../src/navigation/worldmap/catalogue.ts';
import {
  factorOf, originFromQ, screenOf, type ZoomLevel,
} from '../src/navigation/worldmap/geometry.ts';
import { createSessionState, next } from '../src/navigation/worldmap/machine.ts';
import {
  createNavigationEnv, createTravelSession, runTravel, type TravelEnv,
} from '../src/navigation/worldmap/session.ts';

const FRAME = { width: 1_920, height: 1_080 } as const;
const IN_SCAN = 0x12;
const OUT_SCAN = 0x10;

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

/** An 8x8-block texture: enough variance for findTemplate's flat-window rejection and 4x pass. */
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

/** Paste a pattern (at a scale) with its centre at a screen point; clipped to the frame. */
function stamp(buffer: Uint8Array, source: MatchTemplate, centre: Point, scale = 1): void {
  const art = resized(source, scale);
  const left = Math.round(centre.x - art.width / 2);
  const top = Math.round(centre.y - art.height / 2);
  for (let y = 0; y < art.height; y += 1) {
    const row = top + y;
    if (row < 0 || row >= FRAME.height) continue;
    for (let x = 0; x < art.width; x += 1) {
      const column = left + x;
      if (column < 0 || column >= FRAME.width) continue;
      buffer[row * FRAME.width + column] = art.gray[y * art.width + x]!;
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

/**
 * The synthetic site. Its name is screen-fixed art (scale 1 at every level) and its icon is
 * level-0 art (matches at `factor(L)`). The pair offset is (40, -40): the icon sits to the right
 * and above the banner.
 */
const TARGET: SiteTemplate = {
  id: 'synthetic-production-city',
  label: '合成生产城',
  kind: 'city',
  iconAtlas: { x: 420, y: 420 },
  nameAtlas: { x: 300, y: 540 },
  icon: pattern(80, 80, 2),
  name: pattern(150, 50, 1),
  iconScaleAtLevel0: 1,
  nameScaleMode: 'fixed',
  nameScaleAtLevel0: 1,
  entry: 'town',
  tapLevel: 2,
};

/**
 * A target that starts off the map strip and is reached by panning: at q = (0,0) its icon is drawn
 * at client (1580, 1100), past both the strip's right edge and the frame's bottom. Its best
 * placement is q = (400, 416) and its tap-level projection (1294, 759) is inside the tap area.
 */
const FAR_TARGET: SiteTemplate = {
  ...TARGET,
  id: 'synthetic-offscreen-city',
  iconAtlas: { x: 1_100, y: 1_100 },
  nameAtlas: { x: 980, y: 1_220 },
  icon: pattern(80, 80, 4),
  name: pattern(150, 50, 5),
};

type FakeScreen = 'worldmap' | 'town' | 'dungeon-select';

/**
 * The fake game, drawing real frames. `sites` is every site it draws: the target and, when the
 * test asks for them, catalogue landmarks (the real captured art) whose icons anchor the pose.
 */
class FrameGame {
  level: ZoomLevel;
  q: Point;
  screen: FakeScreen = 'worldmap';
  clock = 0;
  captures = 0;
  readonly keys: number[] = [];
  readonly taps: Point[] = [];
  readonly drags: Array<{ from: Point; to: Point }> = [];
  readonly actuator: Actuator;

  constructor(
    readonly target: SiteTemplate,
    start: { readonly level: ZoomLevel; readonly q: Point },
    readonly landmarks: readonly SiteTemplate[] = [],
  ) {
    this.level = start.level;
    this.q = { ...start.q };
    this.actuator = {
      tap: async (at) => {
        this.taps.push(at);
        const icon = this.iconPoint();
        if (this.screen === 'worldmap' && icon !== null && Math.hypot(at.x - icon.x, at.y - icon.y) <= 120) {
          this.screen = this.target.entry;
        }
        return { ok: true } satisfies ActionResult;
      },
      doubleTap: async () => ({ ok: true }),
      holdKey: async (scan) => {
        this.keys.push(scan);
        if (scan === IN_SCAN) this.level = Math.min(2, this.level + 1) as ZoomLevel;
        if (scan === OUT_SCAN) this.level = Math.max(0, this.level - 1) as ZoomLevel;
        return { ok: true } satisfies ActionResult;
      },
      drag: async (from, to) => {
        this.drags.push({ from, to });
        // §10.4: the content follows the pointer, so q_new = q_old - D at the measured gain 1.
        this.q = { x: this.q.x - (to.x - from.x), y: this.q.y - (to.y - from.y) };
        return { ok: true } satisfies ActionResult;
      },
    };
  }

  /** The pose the map is drawn with: q is invariant under the view-centre-anchored zoom (§10.2). */
  pose(): Pose {
    const factor = factorOf(this.level);
    return { origin: originFromQ(this.q, factor), level: this.level, factor, score: 1, by: 'pair' };
  }

  iconPoint(): Point | null {
    if (this.screen !== 'worldmap') return null;
    return screenOf(this.target.iconAtlas, this.pose());
  }

  /** One real frame at the current level and q. */
  render(): RgbaImage {
    const buffer = blank();
    const pose = this.pose();
    const factor = factorOf(this.level);
    // The target's fixed-size banner: the icon moves with the map, the banner keeps its screen
    // offset from it (`nameScaleMode: 'fixed'`).
    const iconCentre = screenOf(this.target.iconAtlas, pose);
    const banner = {
      x: iconCentre.x - (this.target.iconAtlas.x - this.target.nameAtlas.x),
      y: iconCentre.y - (this.target.iconAtlas.y - this.target.nameAtlas.y),
    };
    stamp(buffer, this.target.name, banner, this.target.nameScaleAtLevel0);
    stamp(buffer, this.target.icon, iconCentre, factor * this.target.iconScaleAtLevel0);
    for (const site of this.landmarks) {
      stamp(
        buffer,
        site.icon,
        screenOf(site.iconAtlas, pose),
        factor * site.iconScaleAtLevel0,
      );
    }
    return frameOf(buffer);
  }

  capture = async (): Promise<Frame> => {
    this.captures += 1;
    return { atMs: this.clock, width: FRAME.width, height: FRAME.height, toRgba: async () => this.render() };
  };

  observe = async (frame: Frame): Promise<Observation> => ({
    screen: this.screen,
    atMs: frame.atMs,
    confidence: 1,
  });

  sleep = async (ms: number): Promise<void> => { this.clock += ms; };
  now = (): number => this.clock;
}

function envFor(game: FrameGame): TravelEnv {
  return {
    actuator: game.actuator,
    capture: game.capture,
    observe: game.observe,
    sleep: game.sleep,
    now: game.now,
    log: () => {},
  };
}

describe('nav-production: level measurement on real frames (C1)', () => {
  for (const start of [0, 1, 2] as const) {
    it('reads the level off the frame at start level ' + start + ' and reaches the tap level', async () => {
      const game = new FrameGame(TARGET, { level: start, q: { x: 0, y: 0 } });
      const env = createNavigationEnv(envFor(game));

      // The first observation is detected and posed by the production pipeline alone: the level is
      // the icon scale's measurement, never the session's last state.
      const view = await createTravelSession(TARGET, 'entry', env).observeNext();
      expect(view.screen).toBe('worldmap');
      expect(view.target).not.toBeNull();
      expect(view.level).toBe(start);
      expect(view.pose).not.toBeNull();

      // The canonicalization reads the real level after every press. The pinned-hint defect failed
      // here — before this fix these exact runs returned, from the same frames:
      //   start 0: "zoom press moved 0 -> 0, expected 1", with the key direction misread;
      //   start 1: "canonical zoom unverified: view.level is 1 after three zoom-in presses";
      //   start 2: "zoom press moved 2 -> 2, expected 1".
      const outcome = await runTravel(TARGET, env, 'entry');
      expect(outcome.ok, JSON.stringify({ outcome, keys: game.keys, level: game.level })).toBe(true);
      if (outcome.ok) expect(outcome.entered).toBe('town');
      // §8.5: the presses run only until the measured saturation; extra presses at level 2 are
      // no-ops and are skipped. Navigation and the tap still stay at level 2.
      expect(game.keys).toEqual(start === 0 ? [IN_SCAN, IN_SCAN] : start === 1 ? [IN_SCAN] : []);
      expect(game.level).toBe(2);
      expect(game.taps).toHaveLength(1);
      expect(game.screen).toBe('town');
    }, 60_000);
  }
});

describe('nav-production: an off-screen target has a pose (C2)', () => {
  it('poses from a catalogue landmark so the machine can drag instead of failing level unmeasured', async () => {
    const catalogue = buildCatalogue();
    const vnh = catalogue.get('vnh');
    const royal = catalogue.get('city-royal');
    expect(vnh).toBeDefined();
    expect(royal).toBeDefined();
    if (vnh === undefined || royal === undefined) return;

    // The target is off the strip; two real catalogue icons are in view at q = (0,0), level 0.
    const game = new FrameGame(FAR_TARGET, { level: 0, q: { x: 0, y: 0 } }, [vnh, royal]);
    const session = createTravelSession(FAR_TARGET, 'entry', createNavigationEnv(envFor(game)));

    const view = await session.observeNext();

    expect(view.screen).toBe('worldmap');
    expect(view.target).toBeNull();
    expect(view.level).toBe(0);
    expect(view.pose).not.toBeNull();
    expect(view.pose!.by).toBe('landmark');
    expect(view.pose!.level).toBe(0);
    // P = iconAtlas - (icon.at - stripOrigin) / factor: the landmark sits at q = (0,0), so P = (0,0).
    expect(Math.abs(view.pose!.origin.x)).toBeLessThanOrEqual(3);
    expect(Math.abs(view.pose!.origin.y)).toBeLessThanOrEqual(3);
    expect(view.landmarks.map((landmark) => landmark.id)).toContain('vnh');
    // The landmark carries its atlas coordinate, not just a screen point.
    const anchor = view.landmarks.find((landmark) => landmark.id === 'vnh');
    expect(anchor?.atlas).toEqual(vnh.iconAtlas);

    // The reducer sees a measurable level and a pose, so SEEK plans a drag rather than failing
    // "level unmeasured and no target pair detected" before any pan.
    const state: SessionState = {
      ...createSessionState(FAR_TARGET, 'entry', 0),
      phase: 'seek',
      level: 0,
      lastEvidence: 'seek',
      phaseAtMs: 0,
    };
    // The frame is level 0; the first decision is the level-2 zoom-in, not a drag.
    let step = next(state, view);
    expect(step.decision.kind, JSON.stringify(step.decision)).toBe('op');
    if (step.decision.kind !== 'op') return;
    expect(step.decision.op.op.kind).toBe('key');
    expect(step.decision.op.op.kind === 'key' && step.decision.op.op.purpose).toBe('zoom-in');

    // Level 1 is the intermediate rung; then level 2, where the target coordinate is outside the
    // tap area and the machine drags.
    const mid = { ...view, level: 1 as const, pose: view.pose === null ? null : { ...view.pose, level: 1 as const, factor: 1.52 } };
    step = next(step.state, mid);
    expect(step.decision.kind).toBe('op');
    if (step.decision.kind !== 'op') return;
    expect(step.decision.op.op.kind).toBe('key');
    const zoomed = { ...view, level: 2 as const, pose: view.pose === null ? null : { ...view.pose, level: 2 as const, factor: 2.4 } };
    step = next(step.state, zoomed);
    expect(step.decision.kind, JSON.stringify(step.decision)).toBe('op');
    if (step.decision.kind !== 'op') return;
    const op = step.decision.op.op;
    expect(op.kind).toBe('drag');
    expect(step.state.phase).toBe('pan');
    expect(step.state.lastEvidence).toBe('target-pan');
    if (op.kind !== 'drag') return;
    expect(op.purpose).toBe('pan');
    expect(Math.hypot(op.to.x - op.from.x, op.to.y - op.from.y)).toBeGreaterThanOrEqual(80);
  }, 60_000);
});
