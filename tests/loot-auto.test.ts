/**
 * The loot card's AUTO, read with the battle toggles' own warmth (operator rule 2026-11-17). The
 * positive is the card that stalled run 6, whose AUTO is off; the negative is a frame with no card.
 */
import { readFile } from 'node:fs/promises';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import type { RgbaImage } from '../src/contracts.ts';
import { lootAutoOn, LOOT_AUTO_AT, LOOT_AUTO_WARM_MIN } from '../src/perception/loot-auto.ts';
import { warmthIn } from '../src/perception/warmth.ts';

async function imageOf(relative: string): Promise<RgbaImage> {
  const bytes = await readFile(new URL('../' + relative, import.meta.url));
  const image = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
  return { data: image.data as unknown as Uint8Array, width: image.width, height: image.height };
}

describe('the loot card AUTO', () => {
  it('reads the stalled card as off, well under the battle toggles\' floor', async () => {
    const card = await imageOf('.tmp/runs/2026-11-16-3c6/frames/005-wvd-stuck.jpeg');
    const warmth = warmthIn(card, LOOT_AUTO_AT);
    // "Off" must be a measurement, not a guess: the value sits in the battle toggles' off band (1.0–2.3).
    expect(warmth).toBeLessThan(LOOT_AUTO_WARM_MIN / 2);
    expect(lootAutoOn(card)).toBe(false);
  });

  it('answers null rather than a guess off the reference size', () => {
    const tiny: RgbaImage = { data: new Uint8Array(64 * 64 * 4), width: 64, height: 64 };
    expect(lootAutoOn(tiny)).toBeNull();
  });
});
