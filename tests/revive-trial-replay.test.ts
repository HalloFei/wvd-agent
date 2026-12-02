import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NEW_REVIVE_PRESS_BOOK, REVIVE_DEFAULTS, ReviveRingTracker, chooseRevivePress } from '../src/policy/revive-qte.ts';

/** The 2026-12-02 trial, replayed exactly as the sampler measured it (see the README beside it). */
const FIXTURE = new URL('../testdata/revive-2026-12-02-trial/frames.json', import.meta.url);

interface Frame { atMs: number; peaks: { radius: number; prominence: number }[] }

function replay(): ReviveRingTracker {
  const frames = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Frame[];
  const tracker = new ReviveRingTracker();
  for (const frame of frames) tracker.observe(frame);
  return tracker;
}

describe('the 2026-12-02 trial that failed', () => {
  it('learns the gate by persistence: the ring at 69 px that 92 % of frames carry', () => {
    const tracker = replay();
    const seen = tracker.snapshot();
    // The old motion rule could not: 0 of 237 frame pairs had a matched moving peak.
    expect(seen.rF).not.toBeNull();
    expect(Math.abs(seen.rF! - 69)).toBeLessThanOrEqual(3);
    // The gate is present in almost every frame; the V-ring is not, so persistence is the witness.
    expect(seen.loops).toBeGreaterThan(3);
  });

  it('measures the sweep it could not fit per sweep: ~950 px/s over a ~280 ms loop', () => {
    const seen = replay().snapshot();
    expect(seen.s).not.toBeNull();
    expect(seen.s!).toBeGreaterThan(500);
    expect(seen.s!).toBeLessThan(1_600);
    expect(seen.periodMs).not.toBeNull();
    expect(seen.periodMs!).toBeGreaterThan(200);
    expect(seen.periodMs!).toBeLessThan(400);
    expect(seen.rMax!).toBeGreaterThan(230);
    expect(seen.rMin!).toBeLessThan(50);
  });

  it('reaches a press decision once the gate and the speed are known', () => {
    const seen = replay().snapshot();
    const decision = chooseRevivePress({ ...seen, loops: REVIVE_DEFAULTS.warmupLoops }, NEW_REVIVE_PRESS_BOOK);
    // Whether this particular instant is inside the band or not, it must not be a refusal to look.
    expect(['press', 'wait']).toContain(decision.kind);
    expect(decision.kind === 'close').toBe(false);
  });
});
