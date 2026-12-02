import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createReviveFileRecorder } from '../src/actions/revive-record.ts';
import type { ReviveRecordEvent } from '../src/actions/revive.ts';
import type { ReviveRingSnapshot } from '../src/policy/revive-qte.ts';

const snapshot: ReviveRingSnapshot = {
  atMs: 10, rF: 214, rV: 300, s: 200, rMin: 40, rMax: 300,
  periodMs: 280, phaseMs: 0, loops: 0, reset: false,
};

describe('the revive QTE recorder', () => {
  it('writes the readings, the events and a half-scale RGBA frame beside them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'revive-record-'));
    const sink = createReviveFileRecorder(dir);
    const image = { width: 4, height: 4, data: new Uint8Array(4 * 4 * 4).fill(7) };
    const events: ReviveRecordEvent[] = [
      { kind: 'engage', atMs: 0 },
      { kind: 'frame', atMs: 10, peaks: [{ radius: 214, prominence: 113 }], snapshot, image },
      { kind: 'end', atMs: 20, result: { ok: true, reason: 'resolved', presses: 1, misses: 0, loops: 3, engagedAtMs: 0, firstPressAtMs: 1_200 } },
    ];
    for (const event of events) sink(event);

    expect(existsSync(join(dir, 'frames.jsonl'))).toBe(true);
    expect(existsSync(join(dir, 'events.jsonl'))).toBe(true);
    expect(existsSync(join(dir, 'summary.json'))).toBe(true);
    const frames = readFileSync(join(dir, 'frames.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(frames).toHaveLength(1);
    expect(frames[0].snapshot.rF).toBe(214);
    // The 4x4 frame is stored at half scale: 2x2 RGBA.
    const files = readdirSync(join(dir, 'frames'));
    expect(files).toEqual(['00001.rgba']);
    expect(readFileSync(join(dir, 'frames', '00001.rgba')).length).toBe(2 * 2 * 4);
    const summary = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8'));
    expect(summary.reason).toBe('resolved');
  });
});
