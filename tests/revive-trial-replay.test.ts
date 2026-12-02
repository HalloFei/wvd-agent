import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  NEW_REVIVE_PRESS_BOOK, REVIVE_DEFAULTS, ReviveRingTracker, chooseRevivePress,
} from '../src/policy/revive-qte.ts';

/** The 2026-12-02 trial, replayed exactly as the sampler measured it (see the README beside it). */
const FIXTURE = new URL('../testdata/revive-2026-12-02-trial/frames.json', import.meta.url);
/** The 23:23 trial: the ring was never seen inside the gate, and the module closed on it. */
const FIXTURE_2323 = new URL('../testdata/revive-2026-12-02-2323-trial/frames.json', import.meta.url);

interface Frame { atMs: number; peaks: { radius: number; prominence: number }[] }

function replay(): ReviveRingTracker {
  const frames = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Frame[];
  const tracker = new ReviveRingTracker();
  for (const frame of frames) tracker.observe(frame);
  return tracker;
}

/** Replay a fixture and take a decision on every frame, with no cooldown and nothing spent. */
function replayDecisions(url: URL): { seen: ReturnType<ReviveRingTracker['snapshot']>; decisions: ReturnType<typeof chooseRevivePress>[] } {
  const frames = JSON.parse(readFileSync(url, 'utf8')) as Frame[];
  const tracker = new ReviveRingTracker();
  const decisions: ReturnType<typeof chooseRevivePress>[] = [];
  for (const frame of frames) decisions.push(chooseRevivePress(tracker.observe(frame), NEW_REVIVE_PRESS_BOOK));
  return { seen: tracker.snapshot(), decisions };
}

describe('the 2026-12-02 23:23 trial (the ring was never seen inside the gate)', () => {
  it('probes the loop bottom instead of closing the trial', () => {
    const { seen, decisions } = replayDecisions(FIXTURE_2323);
    // The gate the persistence rule learns — the ring at 71 px.
    expect(seen.rF).not.toBeNull();
    expect(Math.abs(seen.rF! - 71)).toBeLessThanOrEqual(4);
    expect(seen.periodMs!).toBeGreaterThan(200);
    expect(seen.periodMs!).toBeLessThan(400);
    // The band is empty: the observed ring floor sits *above* the gate. This is what used to close.
    expect(seen.rMin!).toBeGreaterThan(seen.rF!);
    // ... and the module now probes instead: never a close, at least one probe.
    expect(decisions.some((decision) => decision.kind === 'close')).toBe(false);
    expect(decisions.some((decision) => decision.kind === 'press' && decision.probe === true)).toBe(true);
  });
});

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

  it('places the fitted phase on the ring it measured', () => {
    // The phase is what the press predicts from, so it must reconstruct the observed radius:
    // r = R_max - s*phase/1000. Measured on this fixture the median error is 25 px and the p90 69 px
    // against a 250 px range; an anchor that belongs to the wrong candidate fit is off by ~125 px.
    const frames = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Frame[];
    const tracker = new ReviveRingTracker();
    const errors: number[] = [];
    for (const frame of frames) {
      const seen = tracker.observe(frame);
      if (seen.rV === null || seen.periodMs === null || seen.phaseMs === null || seen.s === null || seen.rMax === null) continue;
      errors.push(Math.abs(seen.rMax - (seen.s * seen.phaseMs) / 1000 - seen.rV));
    }
    errors.sort((a, b) => a - b);
    expect(errors.length).toBeGreaterThan(40);
    expect(errors[Math.floor(errors.length / 2)]!).toBeLessThan(60);
    expect(errors[Math.floor(errors.length * 0.9)]!).toBeLessThan(120);
  });

  it('reaches a press decision once the gate and the speed are known', () => {
    const seen = replay().snapshot();
    const decision = chooseRevivePress({ ...seen, loops: REVIVE_DEFAULTS.warmupLoops }, NEW_REVIVE_PRESS_BOOK);
    // Whether this particular instant is inside the band or not, it must not be a refusal to look.
    expect(['press', 'wait']).toContain(decision.kind);
    expect(decision.kind === 'close').toBe(false);
  });
});
