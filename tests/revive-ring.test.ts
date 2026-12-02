import { readFile } from 'node:fs/promises';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import type { RgbaImage } from '../src/contracts.ts';
import { REVIVE_RADIUS_MAX, reviveRingFacts } from '../src/perception/revive-ring.ts';

/** The 2026-11-30 live judgment circle and the command screen whose close-X window false-positives. */
const FIXTURE = new URL('../testdata/revive-2026-11-30/', import.meta.url);

async function imageAt(name: string): Promise<RgbaImage> {
  const decoded = jpeg.decode(await readFile(new URL(name, FIXTURE)), { useTArray: true });
  return { data: decoded.data, width: decoded.width, height: decoded.height };
}

describe('the revive QTE’s judgment ring', () => {
  it('finds it at 214 px about the frame centre, where the live fit put it', async () => {
    const image = await imageAt('qte-circle.jpg');
    const facts = reviveRingFacts(image);
    expect(Math.abs(facts.centre.x - 960)).toBeLessThanOrEqual(2);
    expect(Math.abs(facts.centre.y - 539)).toBeLessThanOrEqual(2);
    const top = facts.peaks[0];
    expect(top).toBeDefined();
    expect(Math.abs(top!.radius - 214)).toBeLessThanOrEqual(3);
    // The fit's own score on the live frame: 114 luma over the annulus background.
    expect(top!.prominence).toBeGreaterThan(25);
    // The soft amber hand-glow, measured at 38 — a second, weaker circular edge, not a ring.
    expect(facts.peaks.some((p) => Math.abs(p.radius - 71) <= 3)).toBe(true);
  });

  it('measures past the far edge of the trial: the live V-ring reached 269 px', () => {
    // The 2026-12-02 trial's V-ring tops out at ~269 px; a 260 px band clipped exactly that.
    expect(REVIVE_RADIUS_MAX).toBeGreaterThanOrEqual(320);
  });

  it('reads no ring on the command screen, whose close-X window is 0.0557', async () => {
    const facts = reviveRingFacts(await imageAt('command-screen.jpg'));
    // Measured 2026-11-30: no peak clears 25 anywhere in 40..260 px on that frame. This is what keeps
    // the close-X window's false positive from naming a revive prompt that is not there.
    expect(facts.peaks).toEqual([]);
  });
});
