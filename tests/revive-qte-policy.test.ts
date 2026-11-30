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

const snap = (o: Partial<ReviveRingSnapshot> = {}): ReviveRingSnapshot => ({
  atMs: 10_000, rF: 90, rV: 80, s: 200, rMin: 40, rMax: 300, loops: 3, reset: false, ...o,
});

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
  it('presses once the predicted radius is inside the gate, ahead by the latency carry', () => {
    // target 65, carry 200 px/s * 64 ms = 12.8 -> press at or below 77.8 px
    expect(chooseRevivePress(snap({ rV: 80 }), NEW_REVIVE_PRESS_BOOK).kind).toBe('wait');
    const press = chooseRevivePress(snap({ rV: 76 }), NEW_REVIVE_PRESS_BOOK);
    expect(press.kind).toBe('press');
    expect(press.kind === 'press' ? press.targetRadius : 0).toBe(65);
  });

  it('waits out the warm-up sweeps', () => {
    const decision = chooseRevivePress(snap({ loops: 1 }), NEW_REVIVE_PRESS_BOOK);
    expect(decision).toEqual({ kind: 'wait', reason: 'warming-up' });
  });

  it('closes a gate too small to hold the ring', () => {
    expect(chooseRevivePress(snap({ rF: 44, rMin: 40 }), NEW_REVIVE_PRESS_BOOK))
      .toEqual({ kind: 'close', reason: 'empty-window' });
  });

  it('stops at the miss budget', () => {
    expect(chooseRevivePress(snap(), { presses: 2, misses: REVIVE_DEFAULTS.missBudget, lastAtMs: null }))
      .toEqual({ kind: 'close', reason: 'misses-spent' });
  });

  it('refuses a tap inside the game’s own interval between accepted taps', () => {
    // Operator, 2026-12-01: taps less than ~1 s apart are ignored by the game — only the first counts.
    const inside = { presses: 1, misses: 0, lastAtMs: 10_000 - 500 };
    expect(chooseRevivePress(snap({ rV: 76 }), inside)).toEqual({ kind: 'wait', reason: 'cooldown' });
    const ready = { presses: 1, misses: 0, lastAtMs: 10_000 - 1_000 };
    expect(chooseRevivePress(snap({ rV: 76 }), ready).kind).toBe('press');
  });
});
