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

const TAP_LEVEL: ZoomLevel = 2;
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

describe('nav-plan: level-2 target-offset navigation', () => {
  it('taps a pair found at level 2 and carries the attempts forward', () => {
    const state = seekState({ level: 2 });
    const before = structuredClone(state);
    const pair = pairFor(TARGET, { x: 228, y: 0 }, 2);
    const step = next(state, viewOf(500, { level: 2, pose: poseAt({ x: 228, y: 0 }, 2), target: pair }));

    const envelope = opOf(step);
    expect(envelope.op).toEqual({ kind: 'tap', at: pair.tapPoint, purpose: 'target' });
    expect(envelope.settleMs).toBe(300);
    expect(envelope.expect).toEqual({ kind: 'screen', oneOf: ['dungeon-select', 'loading'] });
    expect(step.state.phase).toBe('tap');
    expect(step.state.attempts.taps).toBe(1);
    expect(step.state.level).toBe(2);
    expect(step.state.lastEvidence).toBe('tap-issued');
    // I1: the tap is the matched pair's own point, never a projection.
    expect(envelope.op.kind === 'tap' && envelope.op.at).toEqual(pair.tapPoint);
    expect(state).toEqual(before);
  });

  it('drags toward the target when its level-2 screen point is outside the tap area', () => {
    const state = seekState({ level: 2, q: { x: 0, y: 0 } });
    const step = next(state, viewOf(1_000, { level: 2, pose: poseAt({ x: 0, y: 0 }, 2) }));
    const envelope = dragOp(step);
    expect(envelope.op.purpose).toBe('pan');
    expect(insideParchment(envelope.op.from)).toBe(true);
    expect(insideParchment(envelope.op.to)).toBe(true);
    expect(step.state.phase).toBe('pan');
    expect(step.state.lastEvidence).toBe('target-pan');
    expect(step.state.attempts.drags).toBe(1);
  });

  it('zooms to level 2 when the frame is at level 1', () => {
    const step = next(
      seekState({ level: 2 }),
      viewOf(1_000, { level: 2, pose: poseAt({ x: 0, y: 0 }, 1) }),
    );
    const { envelope, op } = keyOp(step);
    expect(op.purpose).toBe('zoom-in');
    expect(op.scan).toBe(ZOOM_KEYS.in);
    expect(envelope.settleMs).toBe(500);
    expect(step.state.phase).toBe('set-level');
    expect(step.state.lastEvidence).toBe('seek-level');
    expect(step.state.plan && step.state.plan.level).toBe(2);
  });

  it('fails input-ignored instead of repeating an identical target pan', () => {
    const step = next(
      seekState({
        phase: 'pan',
        level: 2,
        q: { x: 0, y: 0 },
        lastEvidence: 'target-pan',
        phaseAtMs: 1_000,
      }),
      viewOf(2_000, { level: 2, pose: poseAt({ x: 0, y: 0 }, 2) }),
    );
    const outcome = failureOf(step);
    expect(outcome.reason).toBe('input-ignored');
    expect(outcome.detail).toContain('target pan moved nothing');
    expect(step.state.phase).toBe('failed');
  });
});

describe('nav-plan: canonical zoom', () => {
  for (const start of [0, 1, 2] as ZoomLevel[]) {
    it('saturates from level ' + start + ' to level 2 in the presses the rung needs, then taps there', () => {
      let level: ZoomLevel = start;
      let state = createSessionState(TARGET, 'entry', 0);
      const presses = 2 - start;
      for (let press = 0; press < presses; press += 1) {
        const step = next(state, viewOf(100 + press * 500, { level, pose: poseAt({ x: 228, y: 0 }, level) }));
        const { op } = keyOp(step);
        expect(op.purpose).toBe('zoom-in');
        expect(op.scan).toBe(ZOOM_KEYS.in);
        state = step.state;
        level = Math.min(2, level + 1) as ZoomLevel;
      }
      // No step-out: the pair is visible and tapped at level 2.
      const pair = pairFor(TARGET, { x: 228, y: 0 }, 2);
      const step = next(state, viewOf(2_000, { level: 2, pose: poseAt({ x: 228, y: 0 }, 2), target: pair }));
      expect(opOf(step).op.kind).toBe('tap');
      expect(step.state.level).toBe(2);
      expect(step.state.keyDirection).toBeNull();
      expect(step.state.attempts.zoomPresses).toBe(presses);
      expect(step.state.attempts.taps).toBe(1);
    });
  }

  it('records an inverted zoom key and uses the working zoom-in key to reach level 2', () => {
    let level: ZoomLevel = 1;
    let state = createSessionState(TARGET, 'entry', 0);
    for (let press = 0; press < 3; press += 1) {
      const step = next(state, viewOf(100 + press * 500, { level }));
      expect(keyOp(step).op.scan).toBe(ZOOM_KEYS.in);
      state = step.state;
      level = Math.max(0, level - 1) as ZoomLevel;
    }
    // The first view after the three presses records the inversion and starts the step-out.
    let step = next(state, viewOf(2_000, { level: 0 }));
    expect(step.state.keyDirection).toBe('e-lowers');
    expect(step.state.level).toBe(0);

    // E lowers, so the working zoom-in key is Q (0x10). From level 0 it takes two presses to 2.
    expect(keyOp(step).op.scan).toBe(ZOOM_KEYS.out);
    expect(keyOp(step).op.purpose).toBe('zoom-in');
    state = step.state;
    step = next(state, viewOf(2_500, { level: 1 }));
    expect(keyOp(step).op.scan).toBe(ZOOM_KEYS.out);
    state = step.state;
    const pair = pairFor(TARGET, { x: 228, y: 0 }, 2);
    step = next(state, viewOf(3_000, { level: 2, pose: poseAt({ x: 228, y: 0 }, 2), target: pair }));
    expect(step.state.level).toBe(2);
    expect(step.state.keyDirection).toBe('e-lowers');
    expect(step.state.attempts.taps).toBe(1);
  });
});

describe('nav-plan: failures and the tap guard', () => {
  it('fails target-not-confirmed when the target screen point is outside the tap area', () => {
    const pair = pairFor(TARGET, { x: 0, y: 0 }, 2);
    pair.tapPoint = { x: 100, y: 100 };
    const step = next(
      seekState({ level: 2 }),
      viewOf(1_000, { level: 2, pose: poseAt({ x: 0, y: 0 }, 2), target: pair }),
    );
    const outcome = failureOf(step);
    expect(outcome.reason).toBe('target-not-confirmed');
    expect(outcome.detail).toContain('not a legal target tap');
    expect(step.state.phase).toBe('failed');
    expect(step.state.attempts.taps).toBe(0);
  });

  it('never taps a pair below the confidence floor', () => {
    const pair = pairFor(TARGET, { x: 228, y: 0 }, 2, { confidence: 0.7 });
    const step = next(
      seekState({ level: 2 }),
      viewOf(1_000, { level: 2, pose: poseAt({ x: 228, y: 0 }, 2), target: pair }),
    );
    expect(failureOf(step).reason).toBe('target-not-confirmed');
    expect(step.state.attempts.taps).toBe(0);
  });

  it('never taps a pair with no name', () => {
    const pair = pairFor(TARGET, { x: 228, y: 0 }, 2, { name: null });
    const step = next(
      seekState({ level: 2 }),
      viewOf(1_000, { level: 2, pose: poseAt({ x: 228, y: 0 }, 2), target: pair }),
    );
    expect(step.decision.kind).toBe('failed');
    expect(step.state.attempts.taps).toBe(0);
  });
});

describe('nav-plan: TAP, the leave poll and LEFT', () => {
  it('waits the full leave poll, retries once with a fresh pair, then fails target-not-confirmed', () => {
    const pair = pairFor(TARGET, { x: 228, y: 0 }, 2);
    let step = next(
      seekState({ level: 2 }),
      viewOf(1_000, { level: 2, pose: poseAt({ x: 228, y: 0 }, 2), target: pair }),
    );
    expect(step.state.attempts.taps).toBe(1);

    // Still worldmap after the tap's settle: the full 6 s leave poll, never an early retap.
    step = next(step.state, viewOf(1_400, { level: 2, pose: poseAt({ x: 228, y: 0 }, 2) }));
    expect(opOf(step).op).toEqual({ kind: 'wait', ms: 6_000, reason: 'leave poll after the first tap' });
    expect(step.state.lastEvidence).toBe('tap-wait');

    // The pair is still there after the poll: exactly one retry.
    step = next(step.state, viewOf(7_500, { level: 2, pose: poseAt({ x: 228, y: 0 }, 2), target: pair }));
    expect(opOf(step).op.kind).toBe('tap');
    expect(step.state.attempts.taps).toBe(2);
    expect(step.state.phase).toBe('tap-retry');

    // Still worldmap after the retry: the same poll, then the failure.
    step = next(step.state, viewOf(7_900, { level: 2 }));
    expect(opOf(step).op.kind).toBe('wait');
    expect(step.state.lastEvidence).toBe('tap-retry-wait');
    step = next(step.state, viewOf(14_000, { level: 2 }));
    expect(failureOf(step).reason).toBe('target-not-confirmed');
    expect(step.state.attempts.taps).toBe(2);
  });

  it('arrives at dungeon-select for a dungeon target', () => {
    const state = seekState({
      phase: 'tap',
      level: 2,
      lastEvidence: 'tap-issued',
      attempts: { taps: 1, drags: 0, zoomPresses: 0 },
    });
    const step = next(state, viewOf(2_000, { screen: 'dungeon-select', level: 2 }));
    if (step.decision.kind !== 'done') throw new Error('expected done');
    expect(step.decision.outcome.ok).toBe(true);
    expect(step.decision.outcome.ok && step.decision.outcome.entered).toBe('dungeon-select');
    expect(step.state.phase).toBe('done');
  });

  it('fails unexpected-arrival when the tap opens the wrong screen', () => {
    const state = seekState({
      phase: 'tap',
      level: 2,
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
      level: 2,
      lastEvidence: 'tap-issued',
      attempts: { taps: 1, drags: 0, zoomPresses: 0 },
    });
    const step = next(state, viewOf(2_000, { screen: 'loading' }));
    const envelope = opOf(step);
    expect(envelope.op.kind).toBe('wait');
    expect(step.state.phase).toBe('left');
  });

  it('re-reads a transient non-world screen before any target tap', () => {
    const step = next(seekState({ attempts: { taps: 0, drags: 0, zoomPresses: 0 } }), viewOf(1_000, { screen: 'town' }));
    const envelope = opOf(step);
    expect(envelope.op.kind).toBe('wait');
    expect(step.state.phase).toBe('seek');
    expect(step.state.screenWaits).toBe(1);
    expect(step.state.attempts.taps).toBe(0);

    // The next frame is the map again: the travel continues, not fails.
    const after = next(step.state, viewOf(2_000, { level: 2, pose: poseAt({ x: 228, y: 0 }, 2) }));
    expect(after.decision.kind).not.toBe('failed');
    expect(after.state.screenWaits).toBe(0);
  });

  it('fails unexpected-arrival after the bounded number of pre-tap screen waits', () => {
    let state = seekState({ attempts: { taps: 0, drags: 0, zoomPresses: 0 } });
    for (let i = 0; i < 3; i += 1) {
      const step = next(state, viewOf(1_000 + i * 500, { screen: 'town' }));
      expect(opOf(step).op.kind).toBe('wait');
      state = step.state;
    }
    const step = next(state, viewOf(3_000, { screen: 'town' }));
    expect(failureOf(step).reason).toBe('unexpected-arrival');
    expect(step.state.screenWaits).toBe(4);
    expect(step.state.attempts.taps).toBe(0);
  });

  const tappedInto = (purpose: 'leave' | 'orient', screen: WorldMapView['screen'], target = TARGET) => {
    const state: SessionState = {
      ...createSessionState(target, purpose, 0),
      phase: 'tap',
      level: 2,
      lastEvidence: 'tap-issued',
      attempts: { taps: 1, drags: 0, zoomPresses: 0 },
    };
    return next(state, viewOf(2_000, { screen, level: 2 }));
  };

  it('does not let the tap phase ceiling erase a late arrival', () => {
    const state: SessionState = {
      ...createSessionState(TARGET, 'entry', 0),
      phase: 'tap',
      level: 2,
      lastEvidence: 'tap-issued',
      attempts: { taps: 1, drags: 0, zoomPresses: 0 },
      phaseAtMs: 0,
    };
    const step = next(state, viewOf(60_000, { screen: 'dungeon-select', level: 2 }));
    if (step.decision.kind !== 'done') throw new Error('expected the late arrival to be accepted');
    expect(step.decision.outcome.ok && step.decision.outcome.entered).toBe('dungeon-select');
  });

  it('expects only the target entry screen after a leave tap', () => {
    const pair = pairFor(TARGET, { x: 228, y: 0 }, 2);
    const step = next(
      seekState({ purpose: 'leave', level: 2 }),
      viewOf(1_000, { level: 2, pose: poseAt({ x: 228, y: 0 }, 2), target: pair }),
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
