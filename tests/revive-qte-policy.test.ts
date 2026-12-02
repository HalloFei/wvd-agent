import { describe, expect, it } from 'vitest';
import {
  NEW_REVIVE_PRESS_BOOK, REVIVE_DEFAULTS, ReviveRingTracker, chooseRevivePress,
  type ReviveRingSnapshot,
} from '../src/policy/revive-qte.ts';

const DT = 1000 / 30;

/** A synthetic trial: a fixed gate plus a ring that sweeps rStart -> rEnd and snaps back. */
function series(o: { rF: number; rStart: number; rEnd: number; s: number; sweeps: number }) {
  const frames: { atMs: number; peaks: { radius: number; prominence: number }[] }[] = [];
  let t = 0;
  for (let sweep = 0; sweep < o.sweeps; sweep += 1) {
    for (let r = o.rStart; r >= o.rEnd; r -= (o.s * DT) / 1000) {
      const radius = Math.round(r);
      // At the crossing the two rings merge into one drawn edge, exactly as a profile sees them.
      const peaks = Math.abs(radius - o.rF) < 6
        ? [{ radius: o.rF, prominence: 110 }]
        : [{ radius, prominence: 110 }, { radius: o.rF, prominence: 100 }];
      frames.push({ atMs: Math.round(t), peaks });
      t += DT;
    }
  }
  return frames;
}

describe('reading a revive trial', () => {
  it('tells the fixed gate from the moving ring and fits the speed over three sweeps', () => {
    const tracker = new ReviveRingTracker();
    const frames = series({ rF: 90, rStart: 300, rEnd: 40, s: 200, sweeps: 4 });
    let seen = tracker.snapshot();
    for (const frame of frames) seen = tracker.observe(frame);
    expect(seen.rF).toBe(90);
    expect(seen.loops).toBeGreaterThanOrEqual(3);
    expect(seen.s!).toBeGreaterThan(190);
    expect(seen.s!).toBeLessThan(210);
    expect(seen.rMin!).toBeLessThanOrEqual(42);
    expect(seen.rMax!).toBeGreaterThanOrEqual(298);
  });

  it('reports no ring when the frame has none', () => {
    const tracker = new ReviveRingTracker();
    tracker.observe({ atMs: 0, peaks: [{ radius: 300, prominence: 110 }, { radius: 90, prominence: 100 }] });
    const gone = tracker.observe({ atMs: 33, peaks: [] });
    expect(gone.rV).toBeNull();
  });
});

describe('when to press', () => {
  const snap = (o: Partial<ReviveRingSnapshot> = {}): ReviveRingSnapshot => (({
    // The live trial's shape: gate 69, ring 269 -> 4 px at 950 px/s over one 280 ms loop.
    atMs: 10_000, rF: 69, rV: 120, s: 950, rMin: 4, rMax: 269,
    periodMs: 280, phaseMs: 200, loops: 3, reset: false, ...o,
  }) as ReviveRingSnapshot);

  it('presses when the ring is predicted to be inside the gate at the judgement instant', () => {
    // phase 250 + latency 64 = 314 ms... capped by the 280 ms loop, so the fixture uses 210:
    // r = 269 - (269-4) * 274/280 = 9.7 px, inside the band [8, 65].
    const press = chooseRevivePress(snap({ phaseMs: 210 }), NEW_REVIVE_PRESS_BOOK);
    expect(press.kind).toBe('press');
    expect(press.kind === 'press' ? Math.round(press.predictedRadius) : 0).toBe(10);
  });

  it('waits while the prediction is still above the gate', () => {
    // phase 150 + 64 = 214 ms -> r = 269 - 950 * 0.214 = 65.7 px, outside [8, 65].
    expect(chooseRevivePress(snap({ phaseMs: 150 }), NEW_REVIVE_PRESS_BOOK).kind).toBe('wait');
  });

  it('refuses a press whose judgement would land after the snap back out', () => {
    // phase 240 + 64 = 304 ms > the 280 ms loop: the ring resets first, so the tap is a certain miss.
    expect(chooseRevivePress(snap({ phaseMs: 240 }), NEW_REVIVE_PRESS_BOOK))
      .toEqual({ kind: 'wait', reason: 'reset-before-judgement' });
  });

  it('waits out the warm-up sweeps', () => {
    expect(chooseRevivePress(snap({ loops: 1 }), NEW_REVIVE_PRESS_BOOK))
      .toEqual({ kind: 'wait', reason: 'warming-up' });
  });

  it('probes the loop bottom when the ring was never seen inside the gate', () => {
    // The 2026-12-02 trial's shape: the band is empty (gate 12, observed ring floor 4), so the only
    // chance is a press aimed at the end of the loop. phase 200 + 64 = 264 ms >= 280 - 25.
    const late = snap({ rF: 12, rMin: 4, periodMs: 280, phaseMs: 200, rMax: 300 });
    expect(chooseRevivePress(late, NEW_REVIVE_PRESS_BOOK)).toMatchObject({ kind: 'press', probe: true });
    const early = snap({ rF: 12, rMin: 4, periodMs: 280, phaseMs: 100, rMax: 300 });
    expect(chooseRevivePress(early, NEW_REVIVE_PRESS_BOOK).kind).toBe('wait');
  });

  it('stops at the miss budget', () => {
    expect(chooseRevivePress(snap(), { presses: 2, misses: REVIVE_DEFAULTS.missBudget, lastAtMs: null }))
      .toEqual({ kind: 'close', reason: 'misses-spent' });
  });

  it('refuses a tap inside the game’s own interval between accepted taps', () => {
    const inside = { presses: 1, misses: 0, lastAtMs: 10_000 - 500 };
    expect(chooseRevivePress(snap(), inside)).toEqual({ kind: 'wait', reason: 'cooldown' });
    const ready = { presses: 1, misses: 0, lastAtMs: 10_000 - 1_000 };
    expect(chooseRevivePress(snap(), ready).kind).toBe('press');
  });
});
