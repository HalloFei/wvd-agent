/**
 * nav-plan: the pure planner and travel state machine (spec §9, plan Task 3).
 *
 * No session, no actuator, no clock: a synthetic WorldMapView sequence is handed to next(), and
 * both the decision and the state it returns are asserted. The fixtures drive the plan's own rules —
 * three-level canonicalization, the tap pair gate, the level-0 placement, the coverage walk and its
 * boundary-versus-swallow discriminator, the leave poll and the arrival classification.
 */
import { describe, expect, it } from 'vitest';
import type { Point, RgbaImage } from '../src/contracts.ts';
import type {
  PairMatch, Pose, SessionState, SiteTemplate, WorldMapView,
} from '../src/navigation/worldmap/contract.ts';
import { createSessionState, next, type Step } from '../src/navigation/worldmap/machine.ts';
import { MAP_CONTENT, boundaryAxes, cellKey, coverageGrid, qWindow } from '../src/navigation/worldmap/plan.ts';
import {
  ZOOM_KEYS, factorOf, originFromQ, parchmentRect, projectionAtLevel, tapAreaRect,
  type ZoomLevel,
} from '../src/navigation/worldmap/geometry.ts';

const TAP_LEVEL: ZoomLevel = 1;
const TARGET: SiteTemplate = {
  id: 'ffxi-gcn',
  label: '北穿幽冥城',
  kind: 'dungeon',
  iconAtlas: { x: 708, y: 365 },
  nameAtlas: { x: 601, y: 390 },
  icon: { width: 2, height: 2, gray: new Uint8Array([10, 20, 30, 40]) },
  name: { width: 2, height: 2, gray: new Uint8Array([40, 30, 20, 10]) },
  iconScaleAtLevel0: 1,
  nameScaleMode: 'fixed',
  nameScaleAtLevel0: 1,
  entry: 'dungeon-select',
  tapLevel: TAP_LEVEL,
};

const IMAGE: RgbaImage = { width: 4, height: 4, data: new Uint8Array(16).fill(96) };
const AREA = tapAreaRect();

function poseAt(q: Point, level: ZoomLevel): Pose {
  return { origin: originFromQ(q, factorOf(level)), level, factor: factorOf(level), score: 1, by: 'pair' };
}

/** The pair the detector would return for a target drawn at the placement q of a level. */
function pairFor(target: SiteTemplate, q: Point, level: ZoomLevel, overrides: Partial<PairMatch> = {}): PairMatch {
  const at = projectionAtLevel(target.iconAtlas, q, level);
  return {
    icon: { at, score: 0.95, scale: factorOf(level) * target.iconScaleAtLevel0 },
    name: { at: { x: at.x, y: at.y - 20 }, score: 0.95 },
    tapPoint: at,
    confidence: 0.97,
    level,
    ...overrides,
  };
}

function viewOf(atMs: number, overrides: Partial<WorldMapView> = {}): WorldMapView {
  return {
    atMs,
    screen: 'worldmap',
    image: IMAGE,
    level: null,
    pose: null,
    target: null,
    landmarks: [],
    tapArea: AREA,
    ...overrides,
  };
}

/** A session already in SEEK; createSessionState is the public constructor and the reducer is pure. */
function seekState(overrides: Partial<SessionState> = {}): SessionState {
  return {
    ...createSessionState(TARGET, 'entry', 0),
    phase: 'seek',
    phaseAtMs: 0,
    lastEvidence: 'seek',
    ...overrides,
  };
}

function opOf(step: Step) {
  if (step.decision.kind !== 'op') throw new Error('expected an op decision, got ' + step.decision.kind);
  return step.decision.op;
}

function failureOf(step: Step) {
  if (step.decision.kind !== 'failed') throw new Error('expected a failed decision, got ' + step.decision.kind);
  if (step.decision.outcome.ok) throw new Error('expected a failure outcome, got ok');
  return step.decision.outcome;
}

function dragLength(op: { from: Point; to: Point }): number {
  return Math.hypot(op.to.x - op.from.x, op.to.y - op.from.y);
}

function insideParchment(point: Point): boolean {
  const rect = parchmentRect();
  return point.x >= rect.x && point.x <= rect.x + rect.width
    && point.y >= rect.y && point.y <= rect.y + rect.height;
}

function keyOp(step: Step) {
  const envelope = opOf(step);
  if (envelope.op.kind !== 'key') throw new Error('expected a key op, got ' + envelope.op.kind);
  return { envelope, op: envelope.op };
}

function dragOp(step: Step) {
  const envelope = opOf(step);
  if (envelope.op.kind !== 'drag') throw new Error('expected a drag op, got ' + envelope.op.kind);
  return { envelope, op: envelope.op };
}

describe('nav-plan: CONFIRM and the tap pair gate', () => {
  it('taps a pair found at the tap level and carries the attempts forward', () => {
    const state = seekState({ level: 1 });
    const before = structuredClone(state);
    const pair = pairFor(TARGET, { x: 228, y: 0 }, 1);
    const step = next(state, viewOf(500, { level: 1, pose: poseAt({ x: 228, y: 0 }, 1), target: pair }));

    const envelope = opOf(step);
    expect(envelope.op).toEqual({ kind: 'tap', at: pair.tapPoint, purpose: 'target' });
    expect(envelope.settleMs).toBe(300);
    expect(envelope.expect).toEqual({ kind: 'screen', oneOf: ['dungeon-select', 'loading'] });
    expect(step.state.phase).toBe('tap');
    expect(step.state.attempts.taps).toBe(1);
    expect(step.state.level).toBe(1);
    expect(step.state.lastEvidence).toBe('tap-issued');
    // I1: the tap is the matched pair's own point, never a projection.
    expect(envelope.op.kind === 'tap' && envelope.op.at).toEqual({ x: 960, y: 274 });
    // The input state was not mutated.
    expect(state).toEqual(before);
  });

  it('brings a detected target in at level 0 before zooming to the tap level', () => {
    const pair = pairFor(TARGET, { x: 0, y: 0 }, 0);
    const step = next(
      seekState({ level: 0 }),
      viewOf(1_000, { level: 0, pose: poseAt({ x: 0, y: 0 }, 0), target: pair }),
    );
    const envelope = dragOp(step);
    expect(envelope.op.purpose).toBe('centre');
    expect(envelope.op.to.x).toBeLessThan(envelope.op.from.x);
    expect(insideParchment(envelope.op.from)).toBe(true);
    expect(insideParchment(envelope.op.to)).toBe(true);
    expect(step.state.phase).toBe('pan');
    expect(step.state.lastEvidence).toBe('centre');
    expect(step.state.attempts.drags).toBe(1);
  });

  it('zooms to the tap level once the level-0 placement is reached', () => {
    const pair = pairFor(TARGET, { x: 228, y: 0 }, 0);
    const step = next(
      seekState({ level: 0 }),
      viewOf(1_000, { level: 0, pose: poseAt({ x: 228, y: 0 }, 0), target: pair }),
    );
    const { envelope, op } = keyOp(step);
    expect(op.purpose).toBe('zoom-in');
    expect(op.scan).toBe(ZOOM_KEYS.in);
    expect(envelope.settleMs).toBe(500);
    expect(step.state.phase).toBe('set-level');
    expect(step.state.lastEvidence).toBe('confirm');
    expect(step.state.plan && step.state.plan.level).toBe(1);
  });

  it('restarts the centre ceiling when the target appears late in the seek walk', () => {
    // A coverage pan has been running since t=0; the pair shows up at 44 s, inside SEEK's 45 s.
    const pair = pairFor(TARGET, { x: 0, y: 0 }, 0);
    let step = next(
      seekState({
        phase: 'pan',
        level: 0,
        q: { x: 0, y: 0 },
        lastEvidence: 'coverage',
        phaseAtMs: 0,
        coverage: { visited: ['0,0'], signature: 'sig:before' },
      }),
      viewOf(44_000, { level: 0, pose: poseAt({ x: 0, y: 0 }, 0), target: pair }),
    );
    const centre = dragOp(step);
    expect(centre.op.purpose).toBe('centre');
    // The centre subtype starts now, not when the coverage pan did.
    expect(step.state.phaseAtMs).toBe(44_000);

    // 500 ms later the placement is reached: the centre ceiling must not spend SEEK's clock.
    step = next(
      step.state,
      viewOf(44_500, {
        level: 0,
        pose: poseAt({ x: 228, y: 0 }, 0),
        target: pairFor(TARGET, { x: 228, y: 0 }, 0),
      }),
    );
    const zoom = keyOp(step);
    expect(zoom.op.purpose).toBe('zoom-in');
    expect(step.state.phase).toBe('set-level');
  });

  it('fails input-ignored instead of repeating an identical centre drag', () => {
    // The drag was planned from q (0,0); the same q comes back, so the gesture moved nothing.
    const step = next(
      seekState({
        phase: 'pan',
        level: 0,
        q: { x: 0, y: 0 },
        lastEvidence: 'centre',
        phaseAtMs: 1_000,
      }),
      viewOf(2_000, { level: 0, pose: poseAt({ x: 0, y: 0 }, 0) }),
    );
    const outcome = failureOf(step);
    expect(outcome.reason).toBe('input-ignored');
    expect(outcome.detail).toContain('centre');
    expect(outcome.detail).toContain('no measured boundary');
    expect(step.state.phase).toBe('failed');
    expect(step.state.attempts.drags).toBe(0);
  });
});

describe('nav-plan: SEEK and the coverage walk', () => {
  it('drags toward the next coverage cell when a pose shows the map elsewhere', () => {
    const step = next(
      seekState({ level: 0, q: { x: 0, y: 0 } }),
      viewOf(1_000, { level: 0, pose: poseAt({ x: 0, y: 0 }, 0) }),
    );
    const { envelope, op } = dragOp(step);
    expect(op.purpose).toBe('pan');
    expect(op.to.x).toBeLessThan(op.from.x);
    expect(Math.abs(op.from.y - op.to.y)).toBeLessThan(1);
    expect(dragLength(op)).toBeGreaterThanOrEqual(80);
    expect(dragLength(op)).toBeLessThanOrEqual(400);
    expect(insideParchment(op.from)).toBe(true);
    expect(insideParchment(op.to)).toBe(true);
    expect(envelope.settleMs).toBe(300);
    expect(envelope.expect).toEqual({ kind: 'view-changed', minPx: 8 });
    expect(step.state.phase).toBe('pan');
    expect(step.state.attempts.drags).toBe(1);
    expect(step.state.coverage.visited).toContain('0,0');
    expect(step.state.lastEvidence).toBe('coverage');
  });

  it('starts the north-west clamp walk when there is no pose', () => {
    const step = next(seekState({ level: 0 }), viewOf(900, { level: 0 }));
    const { op } = dragOp(step);
    expect(op.purpose).toBe('pan');
    expect(op.to.x).toBeGreaterThan(op.from.x);
    expect(dragLength(op)).toBeGreaterThanOrEqual(80);
    expect(step.state.phase).toBe('pan');
    expect(step.state.attempts.drags).toBe(1);
    expect(step.state.coverage.visited).toContain('northwest:1');
    expect(step.state.lastEvidence).toBe('northwest');
  });

  it('reports not-found once every coverage cell is visited', () => {
    const visited = coverageGrid(MAP_CONTENT).map(cellKey);
    const step = next(seekState({ level: 0, coverage: { visited, signature: null } }), viewOf(2_000, { level: 0 }));
    const outcome = failureOf(step);
    expect(outcome.reason).toBe('not-found');
    expect(step.state.phase).toBe('failed');
    expect(outcome.state).toBe('seek');
  });

  it('does not treat a corner swallow moving away from the clamps as boundary progress', () => {
    // q sits on two clamps, but the planned drag moves east and north, away from both: the map
    // not moving is a swallowed gesture, never evidence that the attempted corner was covered.
    const corner = { x: 0, y: 162.5 };
    const step = next(
      seekState({
        phase: 'pan',
        level: 0,
        q: corner,
        lastEvidence: 'coverage',
        coverage: { visited: [cellKey(corner)], signature: 'sig:before' },
      }),
      viewOf(1_500, { level: 0, pose: poseAt(corner, 0) }),
    );
    const outcome = failureOf(step);
    expect(outcome.reason).toBe('input-ignored');
    expect(outcome.detail).toContain('no measured boundary');
    expect(step.state.phase).toBe('failed');
    expect(step.state.coverage.visited).toEqual([cellKey(corner)]);
  });

  it('marks only the clamp the attempted q delta pushes into', () => {
    const window = qWindow(MAP_CONTENT);
    expect(window).toEqual({ min: { x: 0, y: 0 }, max: { x: 357.5, y: 162.5 } });
    // At the north-west corner, a drag further west/north is blocked by both clamps.
    expect(boundaryAxes({ x: 0, y: 0 }, window, { x: -400, y: -416 })).toEqual(['x-min', 'y-min']);
    // The same q with a drag away from the corner: the clamps explain nothing.
    expect(boundaryAxes({ x: 0, y: 0 }, window, { x: 400, y: 416 })).toEqual([]);
    expect(boundaryAxes({ x: 0, y: 162.5 }, window, { x: 400, y: -416 })).toEqual([]);
    expect(boundaryAxes({ x: 357.5, y: 162.5 }, window, { x: 10, y: 10 })).toEqual(['x-max', 'y-max']);
  });

  it('fails input-ignored when a drag moves nothing with no boundary evidence', () => {
    const step = next(
      seekState({ phase: 'pan', level: 0, q: { x: 200, y: 208 }, lastEvidence: 'coverage' }),
      viewOf(1_500, { level: 0, pose: poseAt({ x: 200, y: 208 }, 0) }),
    );
    expect(failureOf(step).reason).toBe('input-ignored');
    expect(step.state.phase).toBe('failed');
  });

  it('fails input-ignored when the level is unknown and no pair is detected', () => {
    const step = next(seekState(), viewOf(800, { level: null }));
    expect(failureOf(step).reason).toBe('input-ignored');
    expect(step.state.phase).toBe('failed');
    expect(step.state.attempts.taps).toBe(0);
  });
});

describe('nav-plan: canonical zoom', () => {
  for (const start of [0, 1, 2] as ZoomLevel[]) {
    it('saturates from level ' + start + ' to max-in in three presses, then steps out to level 1', () => {
      let level: ZoomLevel = start;
      let step = next(createSessionState(TARGET, 'entry', 0), viewOf(100, { level }));

      for (let press = 0; press < 3; press += 1) {
        const { envelope, op } = keyOp(step);
        expect(op.purpose).toBe('zoom-in');
        expect(op.scan).toBe(ZOOM_KEYS.in);
        expect(envelope.settleMs).toBe(500);
        level = Math.min(2, level + 1) as ZoomLevel;
        step = next(step.state, viewOf(600 + press * 500, { level }));
      }

      // The step out of saturation: one zoom-out press.
      const stepOut = keyOp(step);
      expect(stepOut.op.purpose).toBe('zoom-out');
      expect(stepOut.op.scan).toBe(ZOOM_KEYS.out);

      // The pair is visible at the tap level after the step-out: canonicalize, then tap.
      const pair = pairFor(TARGET, { x: 228, y: 0 }, 1);
      step = next(step.state, viewOf(2_200, { level: 1, pose: poseAt({ x: 228, y: 0 }, 1), target: pair }));
      expect(step.state.level).toBe(1);
      expect(step.state.keyDirection).toBeNull();
      expect(step.state.attempts.zoomPresses).toBe(4);
      expect(step.state.attempts.taps).toBe(1);
      expect(opOf(step).op.kind).toBe('tap');
    });
  }

  it('records an inverted zoom key and uses the other scan for every later step', () => {
    let level: ZoomLevel = 1;
    let step = next(createSessionState(TARGET, 'entry', 0), viewOf(100, { level }));

    for (let press = 0; press < 3; press += 1) {
      expect(keyOp(step).op.scan).toBe(ZOOM_KEYS.in);
      level = Math.max(0, level - 1) as ZoomLevel;
      step = next(step.state, viewOf(600 + press * 500, { level }));
    }

    // Three nominal E presses ended at max-out: E is the key that lowers, so the token names E.
    expect(step.state.keyDirection).toBe('e-lowers');
    expect(step.state.level).toBe(0);
    // E lowers, so the working zoom-in key is ZOOM_KEYS.out (Q, 0x10) and zoom-out stays E.
    const stepOut = keyOp(step);
    expect(stepOut.op.scan).toBe(ZOOM_KEYS.out);
    expect(stepOut.op.purpose).toBe('zoom-in');
    expect(step.state.attempts.zoomPresses).toBe(4);

    const pair = pairFor(TARGET, { x: 228, y: 0 }, 1);
    step = next(step.state, viewOf(2_200, { level: 1, pose: poseAt({ x: 228, y: 0 }, 1), target: pair }));
    expect(step.state.level).toBe(1);
    expect(step.state.keyDirection).toBe('e-lowers');
    expect(step.state.attempts.taps).toBe(1);
  });

  it('maps each inversion token to the key that actually lowers', () => {
    const zoomOutStep = (keyDirection: SessionState['keyDirection']) =>
      next(seekState({ level: 2, keyDirection }), viewOf(500, { level: 2 }));
    // Nominal: Q (ZOOM_KEYS.out) lowers, so a zoom-out press is Q; 'q-lowers' says the same.
    expect(keyOp(zoomOutStep(null)).op.scan).toBe(ZOOM_KEYS.out);
    expect(keyOp(zoomOutStep('q-lowers')).op.scan).toBe(ZOOM_KEYS.out);
    // The observed inversion: E lowers, so a zoom-out press is E.
    expect(keyOp(zoomOutStep('e-lowers')).op.scan).toBe(ZOOM_KEYS.in);
  });
});

describe('nav-plan: failures and the tap guard', () => {
  it('fails target-not-confirmed when the best placement projects outside the tap area', () => {
    const edge: SiteTemplate = { ...TARGET, id: 'edge', iconAtlas: { x: 1_350, y: 140 } };
    const pair: PairMatch = {
      icon: { at: { x: 600, y: 700 }, score: 0.95, scale: 1 },
      name: { at: { x: 600, y: 740 }, score: 0.95 },
      tapPoint: { x: 600, y: 700 },
      confidence: 0.95,
      level: 0,
    };
    const step = next(
      { ...createSessionState(edge, 'entry', 0), phase: 'seek', phaseAtMs: 0, lastEvidence: 'seek' },
      viewOf(1_000, { level: 0, target: pair }),
    );
    const outcome = failureOf(step);
    expect(outcome.reason).toBe('target-not-confirmed');
    expect(outcome.detail).toContain('tap area');
    expect(step.state.phase).toBe('failed');
    expect(step.state.attempts.taps).toBe(0);
  });

  it('never taps a pair below the confidence floor', () => {
    const pair = pairFor(TARGET, { x: 228, y: 0 }, 1, { confidence: 0.7 });
    const step = next(
      seekState({ level: 1 }),
      viewOf(1_000, { level: 1, pose: poseAt({ x: 228, y: 0 }, 1), target: pair }),
    );
    expect(failureOf(step).reason).toBe('target-not-confirmed');
    expect(step.state.attempts.taps).toBe(0);
  });

  it('never taps a pair with no name', () => {
    const pair = pairFor(TARGET, { x: 228, y: 0 }, 1, { name: null });
    const step = next(
      seekState({ level: 1 }),
      viewOf(1_000, { level: 1, pose: poseAt({ x: 228, y: 0 }, 1), target: pair }),
    );
    expect(step.decision.kind).toBe('failed');
    expect(step.state.attempts.taps).toBe(0);
  });
});

describe('nav-plan: TAP, the leave poll and LEFT', () => {
  it('waits the full leave poll, retries once with a fresh pair, then fails target-not-confirmed', () => {
    const pair = pairFor(TARGET, { x: 228, y: 0 }, 1);
    let step = next(
      seekState({ level: 1 }),
      viewOf(1_000, { level: 1, pose: poseAt({ x: 228, y: 0 }, 1), target: pair }),
    );
    expect(step.state.attempts.taps).toBe(1);

    // Still worldmap after the tap's settle: the full 6 s leave poll, never an early retap.
    step = next(step.state, viewOf(1_400, { level: 1, pose: poseAt({ x: 228, y: 0 }, 1) }));
    expect(opOf(step).op).toEqual({ kind: 'wait', ms: 6_000, reason: 'leave poll after the first tap' });
    expect(step.state.lastEvidence).toBe('tap-wait');

    // The pair is still there after the poll: exactly one retry.
    step = next(step.state, viewOf(7_500, { level: 1, pose: poseAt({ x: 228, y: 0 }, 1), target: pair }));
    expect(opOf(step).op.kind).toBe('tap');
    expect(step.state.attempts.taps).toBe(2);
    expect(step.state.phase).toBe('tap-retry');

    // Still worldmap after the retry: the same poll, then the failure.
    step = next(step.state, viewOf(7_900, { level: 1 }));
    expect(opOf(step).op.kind).toBe('wait');
    expect(step.state.lastEvidence).toBe('tap-retry-wait');
    step = next(step.state, viewOf(14_000, { level: 1 }));
    expect(failureOf(step).reason).toBe('target-not-confirmed');
    expect(step.state.attempts.taps).toBe(2);
  });

  it('arrives at dungeon-select for a dungeon target', () => {
    const state = seekState({
      phase: 'tap',
      level: 1,
      lastEvidence: 'tap-issued',
      attempts: { taps: 1, drags: 0, zoomPresses: 0 },
    });
    const step = next(state, viewOf(2_000, { screen: 'dungeon-select', level: 1 }));
    if (step.decision.kind !== 'done') throw new Error('expected done');
    expect(step.decision.outcome.ok).toBe(true);
    expect(step.decision.outcome.ok && step.decision.outcome.entered).toBe('dungeon-select');
    expect(step.state.phase).toBe('done');
  });

  it('fails unexpected-arrival when the tap opens the wrong screen', () => {
    const state = seekState({
      phase: 'tap',
      level: 1,
      lastEvidence: 'tap-issued',
      attempts: { taps: 1, drags: 0, zoomPresses: 0 },
    });
    const step = next(state, viewOf(2_000, { screen: 'town' }));
    expect(failureOf(step).reason).toBe('unexpected-arrival');
    expect(step.state.phase).toBe('failed');
  });

  it('waits through an arrival loading screen before classifying', () => {
    const state = seekState({
      phase: 'tap',
      level: 1,
      lastEvidence: 'tap-issued',
      attempts: { taps: 1, drags: 0, zoomPresses: 0 },
    });
    const step = next(state, viewOf(2_000, { screen: 'loading' }));
    const envelope = opOf(step);
    expect(envelope.op.kind).toBe('wait');
    expect(step.state.phase).toBe('left');
  });

  it('fails unexpected-arrival when the screen changes before any target tap', () => {
    const step = next(seekState({ attempts: { taps: 0, drags: 0, zoomPresses: 0 } }), viewOf(1_000, { screen: 'town' }));
    expect(failureOf(step).reason).toBe('unexpected-arrival');
    expect(step.state.attempts.taps).toBe(0);
  });

  const tappedInto = (purpose: 'leave' | 'orient', screen: WorldMapView['screen'], target = TARGET) => {
    const state: SessionState = {
      ...createSessionState(target, purpose, 0),
      phase: 'tap',
      level: 1,
      lastEvidence: 'tap-issued',
      attempts: { taps: 1, drags: 0, zoomPresses: 0 },
    };
    return next(state, viewOf(2_000, { screen, level: 1 }));
  };

  it('expects only the target entry screen after a leave tap', () => {
    const pair = pairFor(TARGET, { x: 228, y: 0 }, 1);
    const step = next(
      seekState({ purpose: 'leave', level: 1 }),
      viewOf(1_000, { level: 1, pose: poseAt({ x: 228, y: 0 }, 1), target: pair }),
    );
    expect(opOf(step).expect).toEqual({ kind: 'screen', oneOf: ['dungeon-select', 'loading'] });
  });

  it('arrives at the target entry for a leave purpose', () => {
    const step = tappedInto('leave', 'dungeon-select');
    if (step.decision.kind !== 'done') throw new Error('expected done');
    expect(step.decision.outcome.ok).toBe(true);
    expect(step.decision.outcome.ok && step.decision.outcome.entered).toBe('dungeon-select');
    expect(step.state.phase).toBe('done');
  });

  it('fails unexpected-arrival when leave lands on a screen other than the entry', () => {
    // 'town' used to be accepted for any non-entry purpose; the dungeon target enters via
    // dungeon-select, so a town arrival is the wrong page and must not be reported ok.
    const step = tappedInto('leave', 'town');
    const outcome = failureOf(step);
    expect(outcome.reason).toBe('unexpected-arrival');
    expect(outcome.detail).toContain('dungeon-select');
    expect(step.state.phase).toBe('failed');
  });

  it('arrives at a town entry for an orient purpose', () => {
    const townTarget: SiteTemplate = { ...TARGET, id: 'town-site', entry: 'town' };
    const step = tappedInto('orient', 'town', townTarget);
    if (step.decision.kind !== 'done') throw new Error('expected done');
    expect(step.decision.outcome.ok && step.decision.outcome.entered).toBe('town');
  });

  it('fails unexpected-arrival when orient lands on a non-entry page', () => {
    // 'dungeon' was in the old leave/orient arrival list; it is not this target's entry page.
    const step = tappedInto('orient', 'dungeon');
    expect(failureOf(step).reason).toBe('unexpected-arrival');
    expect(step.state.phase).toBe('failed');
  });
});

describe('nav-plan: budgets and ceilings', () => {
  it('fails budget when the session clock passes the global budget', () => {
    const step = next(seekState({ level: 0 }), viewOf(90_001, { level: 0 }));
    const outcome = failureOf(step);
    expect(outcome.reason).toBe('budget');
    expect(outcome.state).toBe('seek');
    expect(step.state.phase).toBe('failed');
  });

  it('fails budget when the centre phase ceiling is passed', () => {
    const step = next(
      seekState({
        phase: 'pan',
        level: 0,
        q: { x: 0, y: 0 },
        lastEvidence: 'centre',
        phaseAtMs: 0,
      }),
      viewOf(6_001, { level: 0, pose: poseAt({ x: 0, y: 0 }, 0) }),
    );
    expect(failureOf(step).reason).toBe('budget');
    expect(failureOf(step).detail).toContain('ceiling');
  });
});
