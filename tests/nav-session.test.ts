/**
 * nav-session: the op executor and the travel session driver (spec §12.2, §12.4; plan Task 4).
 *
 * The whole loop runs against a fake game and the session's own test seam, `perceive`: no image
 * fixture and no game process. The fake game changes its zoom level, its level-0 offset and its
 * screen exactly as the executed ops land, and `perceive` renders the WorldMapView the real
 * capture→gate→detect→geometry pipeline would answer (a pair at the icon's projected point, a pose
 * from that icon). The real reducer (Task 3) is driven unchanged, one op per view.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ActionResult, Actuator, Frame, Observation, Point, RgbaImage, ScreenId } from '../src/contracts.ts';
import { decodePng } from '../src/perception/ledger.ts';
import type { PairMatch, Pose, SiteTemplate, WorldMapView } from '../src/navigation/worldmap/contract.ts';
import {
  MAP_STRIP, factorOf, originFromQ, screenOf, tapAreaRect, type ZoomLevel,
} from '../src/navigation/worldmap/geometry.ts';
import { dragEnvelope } from '../src/navigation/worldmap/plan.ts';
import { OpExecutor } from '../src/navigation/worldmap/execute.ts';
import {
  createNavigationEnv, createTravelSession, poseFromPair, runTravel, type TravelEnv,
} from '../src/navigation/worldmap/session.ts';

/** A tiny target: the session never runs the detector behind `perceive`, so the art is a placeholder. */
const TARGET: SiteTemplate = {
  id: 'ffxi-zone3',
  label: '第三区-城内2F-',
  kind: 'dungeon',
  iconAtlas: { x: 300, y: 300 },
  nameAtlas: { x: 320, y: 340 },
  icon: { width: 2, height: 2, gray: new Uint8Array([10, 20, 30, 40]) },
  name: { width: 2, height: 2, gray: new Uint8Array([40, 30, 20, 10]) },
  iconScaleAtLevel0: 1,
  nameScaleMode: 'fixed',
  nameScaleAtLevel0: 1,
  entry: 'dungeon-select',
  tapLevel: 2,
};

/** The same target whose entry page is the town. */
const TOWN_TARGET: SiteTemplate = {
  ...TARGET,
  id: 'vnh',
  label: '诺森霍洛村',
  kind: 'city',
  entry: 'town',
};

/** A frame's pixels are never read behind `perceive`; one small buffer serves them all. */
const IMAGE: RgbaImage = { width: 4, height: 4, data: new Uint8Array(16).fill(96) };

/** The three screens this fake game can draw: all plain Observation variants, no payload. */
type FakeScreen = 'worldmap' | 'town' | 'dungeon-select';

const IN_SCAN = 0x12;
const OUT_SCAN = 0x10;

/**
 * The fake game. Each primitive op moves the state the next view will draw:
 * a key changes the zoom rung, a drag moves q by `gain`, a tap near the icon leaves the map
 * (unless a swallow is armed). The map starts at the target's level-2 placement, so the canonical
 * max-in view can tap the target without a pan.
 */
class FakeGame {
  readonly target: SiteTemplate;
  readonly taps: Point[] = [];
  readonly keys: number[] = [];
  readonly drags: Array<{ from: Point; to: Point; durationMs: number }> = [];
  readonly sleeps: number[] = [];
  clock = 0;
  captures = 0;
  progressCalls = 0;
  perceives = 0;
  level: ZoomLevel = 0;
  q: Point;
  screen: FakeScreen = 'worldmap';
  visible = true;
  swallowedTaps = 0;
  /** Pan gain: the measured movement of the view per pointer pixel (§10.4). */
  gain = 1;
  /** Dragging this many times makes the target appear (a map searched by panning). */
  revealAfterDrags: number | null = null;
  tapResult: ActionResult = { ok: true };
  keyResult: ActionResult = { ok: true };
  dragResult: ActionResult = { ok: true };
  onKey: ((scan: number) => void) | null = null;

  constructor(target: SiteTemplate) {
    this.target = target;
    // q = a - C: the target is at the strip centre at every level (screen = stripOrigin + C).
    this.q = { x: target.iconAtlas.x - 480, y: target.iconAtlas.y - 540 };
    this.actuator = {
      tap: async (at) => {
        this.taps.push(at);
        if (!this.tapResult.ok) return this.tapResult;
        const icon = this.iconPoint();
        if (this.screen === 'worldmap' && icon !== null && Math.hypot(at.x - icon.x, at.y - icon.y) <= 100) {
          if (this.swallowedTaps > 0) this.swallowedTaps -= 1;
          else this.screen = this.target.entry;
        }
        return { ok: true };
      },
      doubleTap: async () => ({ ok: true }),
      holdKey: async (scan) => {
        this.keys.push(scan);
        if (!this.keyResult.ok) return this.keyResult;
        if (scan === IN_SCAN) this.level = Math.min(2, this.level + 1) as ZoomLevel;
        if (scan === OUT_SCAN) this.level = Math.max(0, this.level - 1) as ZoomLevel;
        this.onKey?.(scan);
        return { ok: true };
      },
      drag: async (from, to, durationMs) => {
        this.drags.push({ from, to, durationMs });
        if (!this.dragResult.ok) return this.dragResult;
        // §10.4: the content follows the pointer, so q_new = q_old - gain * D.
        this.q = {
          x: this.q.x - this.gain * (to.x - from.x),
          y: this.q.y - this.gain * (to.y - from.y),
        };
        if (this.revealAfterDrags !== null && this.drags.length >= this.revealAfterDrags) {
          this.visible = true;
        }
        return { ok: true };
      },
    };
  }

  readonly actuator: Actuator;

  capture = async (): Promise<Frame> => {
    this.captures += 1;
    return { atMs: this.clock, width: 1920, height: 1080, toRgba: async () => IMAGE };
  };

  observe = async (frame: Frame): Promise<Observation> => ({
    screen: this.screen,
    atMs: frame.atMs,
    confidence: 1,
  });

  sleep = async (ms: number): Promise<void> => {
    this.sleeps.push(ms);
    this.clock += ms;
  };

  /** The session's test seam: the view the real detect+geometry pipeline would answer. */
  perceive = async (frame: Frame, screen: ScreenId): Promise<WorldMapView> => {
    this.perceives += 1;
    const factor = factorOf(this.level);
    const pose: Pose = {
      origin: originFromQ(this.q, factor),
      level: this.level,
      factor,
      score: 0.95,
      by: 'pair',
    };
    const icon = screenOf(this.target.iconAtlas, pose);
    const pair: PairMatch | null = screen === 'worldmap' && this.screen === 'worldmap' && this.visible
      ? {
        icon: { at: icon, score: 0.95, scale: factor * this.target.iconScaleAtLevel0 },
        name: { at: { x: icon.x, y: icon.y - 40 }, score: 0.95 },
        tapPoint: icon,
        confidence: 0.97,
        level: this.level,
      }
      : null;
    return {
      atMs: frame.atMs,
      screen,
      image: IMAGE,
      level: this.level,
      // The hand-atlas localiser gives a pose even when the target pair is not visible.
      pose: screen === 'worldmap' ? pose : null,
      target: pair,
      landmarks: [],
      tapArea: tapAreaRect(),
    };
  };

  /** The target icon's current screen point, or null when the map is gone. */
  iconPoint(): Point | null {
    if (this.screen !== 'worldmap') return null;
    const pose: Pose = {
      origin: originFromQ(this.q, factorOf(this.level)),
      level: this.level,
      factor: factorOf(this.level),
      score: 0.95,
      by: 'pair',
    };
    return screenOf(this.target.iconAtlas, pose);
  }
}

function envFor(game: FakeGame, overrides: Partial<TravelEnv> = {}): TravelEnv {
  const env: TravelEnv = {
    actuator: game.actuator,
    capture: game.capture,
    observe: game.observe,
    sleep: game.sleep,
    now: () => game.clock,
    log: () => {},
    progress: () => { game.progressCalls += 1; },
    perceive: game.perceive,
  };
  return { ...env, ...overrides };
}

describe('nav-session: the Phase-1 loop', () => {
  it('travels a dungeon target from the map to the Dungeon Select page', async () => {
    const game = new FakeGame(TARGET);
    const outcome = await runTravel(TARGET, envFor(game), 'entry');

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.entered).toBe('dungeon-select');
      expect(outcome.ops).toBe(3);
    }
    // §8.5: two zoom-ins reach max-in from level 0; the third would be a no-op and is skipped.
    expect(game.keys).toEqual([IN_SCAN, IN_SCAN]);
    expect(game.level).toBe(2);
    expect(game.taps).toHaveLength(1);
    const icon = screenOf(TARGET.iconAtlas, {
      origin: originFromQ({ x: TARGET.iconAtlas.x - 480, y: TARGET.iconAtlas.y - 540 }, factorOf(2)),
      level: 2,
      factor: factorOf(2),
      score: 0.95,
      by: 'pair',
    });
    expect(game.taps[0]!.x).toBeCloseTo(icon.x, 6);
    expect(game.taps[0]!.y).toBeCloseTo(icon.y, 6);
    expect(game.screen).toBe('dungeon-select');
    // One progress call per executed op, and per op only.
    expect(game.progressCalls).toBe(3);
  });

  it('travels a town target to the town', async () => {
    const game = new FakeGame(TOWN_TARGET);
    const outcome = await runTravel(TOWN_TARGET, envFor(game), 'entry');

    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.entered).toBe('town');
    expect(game.screen).toBe('town');
    expect(game.taps).toHaveLength(1);
  });

  it('retries a swallowed first tap after the leave poll', async () => {
    const game = new FakeGame(TARGET);
    game.swallowedTaps = 1;
    const outcome = await runTravel(TARGET, envFor(game), 'entry');

    expect(outcome.ok).toBe(true);
    expect(game.taps).toHaveLength(2);
    expect(game.taps[1]).toEqual(game.taps[0]);
    // §9.4: the retry waits the full leave poll (6 s) on a stable map, not the next frame.
    expect(game.sleeps).toContain(6_000);
    expect(game.screen).toBe('dungeon-select');
  });

  it('recovers when the first capture is stale', async () => {
    const game = new FakeGame(TARGET);
    let stale = 1;
    const capture = async (): Promise<Frame> => {
      if (stale > 0) {
        stale -= 1;
        throw new Error('stale-frame');
      }
      return game.capture();
    };
    const outcome = await runTravel(TARGET, envFor(game, { capture }), 'entry');

    // Contracts §5: one stale reply is retried, never fatal; the whole loop still enters.
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.entered).toBe('dungeon-select');
    expect(game.sleeps.filter((ms) => ms === 200)).toHaveLength(1);
    expect(game.screen).toBe('dungeon-select');
  });

  it('returns input-refused when the actuator refuses a target tap', async () => {
    const game = new FakeGame(TARGET);
    game.tapResult = { ok: false, reason: 'rejected', detail: 'not-foreground' };
    const outcome = await runTravel(TARGET, envFor(game), 'entry');

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.reason).toBe('input-refused');
      expect(outcome.detail).toBe('rejected: not-foreground');
    }
    expect(game.taps).toHaveLength(1);
    expect(game.screen).toBe('worldmap');
  });

  it('returns cancelled when the abort fires between ops', async () => {
    const controller = new AbortController();
    const game = new FakeGame(TARGET);
    game.onKey = () => controller.abort();
    const outcome = await runTravel(TARGET, envFor(game, { abort: controller.signal }), 'entry');

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('cancelled');
    expect(game.keys).toHaveLength(1);
    expect(game.taps).toHaveLength(0);
    expect(game.progressCalls).toBe(1);
  });

  it('returns the machine budget failure when the clock passes 90 s', async () => {
    const game = new FakeGame(TARGET);
    // A game that takes 91 s to answer the first zoom press: the next view is past the budget.
    game.onKey = () => { game.clock += 91_000; };
    const outcome = await runTravel(TARGET, envFor(game), 'entry');

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.reason).toBe('budget');
      expect(outcome.state).toBe('ensure-map');
    }
    expect(game.taps).toHaveLength(0);
  });

  it('refuses a client size the map gestures were not measured on', async () => {
    const game = new FakeGame(TARGET);
    const outcome = await runTravel(TARGET, envFor(game, { clientSize: { width: 1_280, height: 720 } }), 'entry');

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('unsupported-resolution');
    expect(game.captures).toBe(0);
    expect(game.keys).toHaveLength(0);
  });

  it('pans and centres the view when the target is not in the first map view', async () => {
    const game = new FakeGame(TARGET);
    game.q = { x: 0, y: 0 };
    game.visible = false;
    game.revealAfterDrags = 1;
    game.gain = 1;
    const outcome = await runTravel(TARGET, envFor(game), 'entry');

    expect(outcome.ok, JSON.stringify({ outcome, keys: game.keys, drags: game.drags })).toBe(true);
    // One level-2 target-offset drag; the target becomes visible and is tapped at level 2.
    expect(game.drags).toHaveLength(1);
    for (const drag of game.drags) {
      expect(Math.hypot(drag.to.x - drag.from.x, drag.to.y - drag.from.y)).toBeGreaterThanOrEqual(80);
    }
    expect(game.q.x).toBeCloseTo(TARGET.iconAtlas.x - 480, 6);
    expect(game.q.y).toBeCloseTo(TARGET.iconAtlas.y - 540, 6);
    expect(game.taps).toHaveLength(1);
  });
});

describe('nav-session: observeNext', () => {
  it('hands the captured frame and the observed screen to perceive', async () => {
    const game = new FakeGame(TARGET);
    const session = createTravelSession(TARGET, 'entry', envFor(game));

    const view = await session.observeNext();

    expect(game.perceives).toBe(1);
    expect(game.captures).toBe(1);
    expect(view.atMs).toBe(0);
    expect(view.screen).toBe('worldmap');
    expect(view.target).not.toBeNull();
    // The real reducer drives the session from the view it was handed.
    const step = session.next(view);
    expect(step.decision.kind).toBe('op');
    expect(session.state.phase).toBe('ensure-map');
  });

  it('gates a non-worldmap frame with no target before any detection', async () => {
    const game = new FakeGame(TARGET);
    game.screen = 'town';
    const session = createTravelSession(TARGET, 'entry', envFor(game, { perceive: undefined }));

    const view = await session.observeNext();

    expect(view.screen).toBe('town');
    expect(view.target).toBeNull();
    expect(view.pose).toBeNull();
    expect(view.atMs).toBe(0);
  });

  it('propagates a capture that fails three times', async () => {
    const game = new FakeGame(TARGET);
    const attempts: number[] = [];
    const capture = async (): Promise<Frame> => {
      attempts.push(game.clock);
      throw new Error('stale-frame');
    };
    const session = createTravelSession(TARGET, 'entry', envFor(game, { capture }));

    // Contracts §5: three attempts, 200 ms apart, then the failure propagates as before.
    await expect(session.observeNext()).rejects.toThrow('stale-frame');
    expect(attempts).toEqual([0, 200, 400]);
  });

  it('builds a pair pose from the icon geometry', () => {
    const pair: PairMatch = {
      icon: { at: { x: 600, y: 200 }, score: 0.93, scale: factorOf(1) },
      name: { at: { x: 580, y: 240 }, score: 0.9 },
      tapPoint: { x: 600, y: 200 },
      confidence: 0.94,
      level: 1,
    };
    const pose = poseFromPair(TARGET, pair);

    expect(pose).not.toBeNull();
    expect(pose!.level).toBe(1);
    expect(pose!.factor).toBe(1.52);
    expect(pose!.score).toBe(0.93);
    expect(pose!.by).toBe('pair');
    // P = iconAtlas - (icon.at - stripOrigin) / factor (§10.2); screenOf folds it back exactly.
    expect(pose!.origin.x).toBeCloseTo(300 - (600 - MAP_STRIP.x) / 1.52, 9);
    expect(pose!.origin.y).toBeCloseTo(300 - 200 / 1.52, 9);
    expect(screenOf({ x: 300, y: 300 }, pose!).x).toBeCloseTo(600, 9);
    expect(screenOf({ x: 300, y: 300 }, pose!).y).toBeCloseTo(200, 9);
  });
});

describe('nav-session: the executor', () => {
  function executorFor(actuator: Actuator, overrides: { abort?: AbortSignal } = {}) {
    const sleeps: number[] = [];
    let progress = 0;
    const executor = new OpExecutor({
      actuator,
      sleep: async (ms) => { sleeps.push(ms); },
      ...(overrides.abort === undefined ? {} : { abort: overrides.abort }),
      progress: () => { progress += 1; },
    });
    return { executor, sleeps, progress: () => progress };
  }

  function recordingActuator(result: ActionResult = { ok: true }) {
    const calls: string[] = [];
    const drags: Array<{ from: Point; to: Point; durationMs: number }> = [];
    const actuator: Actuator = {
      tap: async (at) => { calls.push('tap ' + at.x + ',' + at.y); return result; },
      doubleTap: async () => result,
      holdKey: async (scan, holdMs) => { calls.push('key ' + scan + ' ' + holdMs); return result; },
      drag: async (from, to, durationMs) => {
        calls.push('drag');
        drags.push({ from, to, durationMs });
        return result;
      },
    };
    return { actuator, calls, drags };
  }

  it('runs a drag with its duration, then its settle, then progress', async () => {
    const { actuator, drags } = recordingActuator();
    const { executor, sleeps, progress } = executorFor(actuator);
    const from = { x: 760, y: 420 };
    const to = { x: 1_160, y: 420 };

    const result = await executor.execute(dragEnvelope(from, to, 'pan'));

    expect(result).toEqual({ ok: true });
    expect(drags).toEqual([{ from, to, durationMs: 300 }]);
    expect(sleeps).toEqual([300]);
    expect(progress()).toBe(1);
    expect(Math.hypot(to.x - from.x, to.y - from.y)).toBeGreaterThanOrEqual(80);
  });

  it('passes a refusal through without settling or reporting progress', async () => {
    const { actuator } = recordingActuator({ ok: false, reason: 'timeout', detail: 'no ack' });
    const { executor, sleeps, progress } = executorFor(actuator);

    const result = await executor.execute(dragEnvelope({ x: 760, y: 420 }, { x: 1_160, y: 420 }, 'pan'));

    expect(result).toEqual({ ok: false, reason: 'timeout', detail: 'no ack' });
    expect(sleeps).toEqual([]);
    expect(progress()).toBe(0);
  });

  it('sends nothing once the abort has fired', async () => {
    const controller = new AbortController();
    controller.abort();
    const { actuator, calls } = recordingActuator();
    const { executor, sleeps, progress } = executorFor(actuator, { abort: controller.signal });

    const result = await executor.execute(dragEnvelope({ x: 760, y: 420 }, { x: 1_160, y: 420 }, 'pan'));

    expect(result).toEqual({ ok: false, reason: 'rejected', detail: 'cancelled' });
    expect(calls).toEqual([]);
    expect(sleeps).toEqual([]);
    expect(progress()).toBe(0);
  });

  it('maps a wait op to the sleep the envelope names', async () => {
    const { actuator } = recordingActuator();
    const { executor, sleeps } = executorFor(actuator);
    const result = await executor.execute({
      op: { kind: 'wait', ms: 6_000, reason: 'leave poll' },
      settleMs: 0,
      expect: { kind: 'none' },
    });
    expect(result).toEqual({ ok: true });
    expect(sleeps).toEqual([6_000]);
  });
});
describe('nav-session: world-map site evidence', () => {
  it('recovers a map frame the classifier named inn-rest', async () => {
    const bytes = readFileSync(new URL('../testdata/screens/2026-11-13-worldmap-ffxi/worldmap-ffxi-1920.png', import.meta.url));
    const image = decodePng(bytes);
    const frame: Frame = { atMs: 0, width: image.width, height: image.height, toRgba: async () => image };
    const actuator: Actuator = {
      tap: async () => ({ ok: true }),
      doubleTap: async () => ({ ok: true }),
      holdKey: async () => ({ ok: true }),
      drag: async () => ({ ok: true }),
    };
    const target: SiteTemplate = { ...TARGET, id: 'ffxi-gcn', label: '北穿幽冥城', entry: 'town' };
    const env: TravelEnv = {
      actuator,
      capture: async () => frame,
      observe: async () => ({ screen: 'inn-rest', atMs: 0, confidence: 0.75, at: { x: 1, y: 1 } }),
      sleep: async () => {},
      now: () => 0,
    };
    const view = await createTravelSession(target, 'entry', env).observeNext();
    expect(view.screen).toBe('worldmap');
    expect(view.image.width).toBe(1_920);
  }, 60_000);
});
