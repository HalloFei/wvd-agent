import { describe, expect, it } from 'vitest';
import type { ActionResult, Actuator, Point } from '../src/contracts.ts';
import {
  REVIVE_TAP_AT, type ReviveRecordEvent, type ReviveSampler, reviveQte,
} from '../src/actions/revive.ts';
import { REVIVE_DEFAULTS } from '../src/policy/revive-qte.ts';
import type { ReviveRingReading } from '../src/policy/revive-qte.ts';

const DT = 1000 / 30;

function series(o: { rF: number; rStart: number; rEnd: number; s: number; sweeps: number }) {
  const frames: ReviveRingReading[] = [];
  let t = 0;
  for (let sweep = 0; sweep < o.sweeps; sweep += 1) {
    for (let r = o.rStart; r >= o.rEnd; r -= (o.s * DT) / 1000) {
      const radius = Math.round(r);
      const peaks = Math.abs(radius - o.rF) < 6
        ? [{ radius: o.rF, prominence: 110 }]
        : [{ radius, prominence: 110 }, { radius: o.rF, prominence: 100 }];
      frames.push({ atMs: Math.round(t), peaks });
      t += DT;
    }
  }
  return frames;
}

/** A sampler that walks a scripted tape and then reports nothing at all. */
function tape(frames: ReviveRingReading[], emptyTail: number): ReviveSampler {
  let index = 0;
  return {
    async sample() {
      if (index < frames.length) {
        const frame = frames[index]!;
        index += 1;
        return frame;
      }
      const atMs = frames.length === 0 ? 0 : frames[frames.length - 1]!.atMs + (index - frames.length + 1) * DT;
      index += 1;
      if (index - frames.length > emptyTail) return null;
      return { atMs: Math.round(atMs), peaks: [] };
    },
  };
}

function tapRecorder() {
  const taps: Point[] = [];
  const actuator: Actuator = {
    async tap(point: Point): Promise<ActionResult> { taps.push(point); return { ok: true }; },
    async doubleTap(): Promise<ActionResult> { return { ok: true }; },
    async holdKey(): Promise<ActionResult> { return { ok: true }; },
    async drag(): Promise<ActionResult> { return { ok: true }; },
  };
  return { taps, actuator };
}

describe('playing one revive trial', () => {
  it('presses once, at the frame centre, and reports the trial resolved', async () => {
    const { taps, actuator } = tapRecorder();
    const result = await reviveQte({
      sampler: tape(series({ rF: 90, rStart: 300, rEnd: 40, s: 200, sweeps: 4 }), 4),
      actuator,
    });
    expect(taps).toEqual([REVIVE_TAP_AT]);
    expect(result.ok).toBe(true);
    expect(result.reason).toBe('resolved');
    expect(result.presses).toBe(1);
  });

  it('taps once to engage and holds the game’s interval before the timing press', async () => {
    const { taps, actuator } = tapRecorder();
    const result = await reviveQte({
      sampler: tape(series({ rF: 90, rStart: 300, rEnd: 40, s: 200, sweeps: 4 }), 4),
      actuator,
      engage: true,
    });
    expect(taps[0]).toEqual(REVIVE_TAP_AT);
    expect(taps.length).toBe(2);
    expect(result.ok).toBe(true);
    // The engage tap and the timing press are at least a second apart: the game ignores the rest.
    expect(result.firstPressAtMs! - result.engagedAtMs!).toBeGreaterThanOrEqual(1_000);
  });

  it('reports every sampled frame and every event to a recorder when one is attached', async () => {
    const { actuator } = tapRecorder();
    const events: ReviveRecordEvent[] = [];
    const result = await reviveQte({
      sampler: tape(series({ rF: 90, rStart: 300, rEnd: 40, s: 200, sweeps: 4 }), 4),
      actuator,
      engage: true,
      record: (event) => events.push(event),
    });
    expect(result.ok).toBe(true);
    // The first frame is the prompt itself, sampled before the engage tap opens the trial.
    expect(events[0]!.kind).toBe('frame');
    expect(events.filter((event) => event.kind === 'engage')).toHaveLength(1);
    expect(events.some((event) => event.kind === 'press')).toBe(true);
    expect(events[events.length - 1]!.kind).toBe('end');
    expect(events.filter((event) => event.kind === 'frame').length).toBeGreaterThan(20);
  });

  it('logs every step with the numbers the decision used', async () => {
    const { actuator } = tapRecorder();
    const lines: string[] = [];
    await reviveQte({
      sampler: tape(series({ rF: 90, rStart: 300, rEnd: 40, s: 200, sweeps: 4 }), 4),
      actuator,
      engage: true,
      log: (line) => lines.push(line),
    });
    expect(lines[0]).toContain('revive QTE: begin engage=yes');
    expect(lines.some((line) => line.match(/revive QTE: engaged atMs=\d+/))).toBe(true);
    expect(lines.some((line) => line.match(/revive QTE: frame atMs=\d+ peaks=300:110,90:100 rF=90\.0 rV=/))).toBe(true);
    // The gate line is the proposed function: gate, ring bottom, speed, window in px and ms, target, carry.
    const gate = lines.find((line) => line.startsWith('revive QTE: gate'));
    expect(gate).toBeDefined();
    expect(gate!).toContain('rF=90.0');
    // The fit is a least-squares regression over the sampled radii: it lands near 200, not on it.
    const speed = /s=([0-9.]+)px\/s/.exec(gate!);
    expect(speed).not.toBeNull();
    expect(Number(speed![1])).toBeGreaterThan(190);
    expect(Number(speed![1])).toBeLessThan(210);
    expect(gate!).toContain('windowMs=');
    expect(gate!).toMatch(/carry=1[12]\.[0-9]px/);
    const pressed = lines.find((line) => line.startsWith('revive QTE: pressed'));
    expect(pressed).toBeDefined();
    // target = (gate + ring bottom)/2; the bottom is the fit's extrapolation, so near 65 rather than
    // exactly 65: (90 + ~35)/2.
    const target = Number(/target=([0-9.]+)/.exec(pressed!)![1]);
    expect(target).toBeGreaterThan(58);
    expect(target).toBeLessThan(68);
    expect(pressed!).toContain('latencyMs=64');
    expect(pressed!).toContain('gapMs=');
    expect(lines[lines.length - 1]).toContain('revive QTE: end reason=resolved');
  });

  it('counts a press whose rings stay as a miss and stops at the budget', async () => {
    const { taps, actuator } = tapRecorder();
    const result = await reviveQte({
      sampler: tape(series({ rF: 90, rStart: 300, rEnd: 40, s: 200, sweeps: 9 }), 4),
      actuator,
      verifyMs: 300,
      // The default budget is 12 s and the default miss budget is 5; this test pins the *mechanical*
      // stop, so it spends two presses and stops there.
      budgetMs: 20_000,
      options: { ...REVIVE_DEFAULTS, missBudget: 2 },
    });
    expect(taps.length).toBe(2);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('misses-spent');
    expect(result.misses).toBe(2);
  });
});
