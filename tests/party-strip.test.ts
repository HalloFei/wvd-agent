import { readFile } from 'node:fs/promises';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import type { RgbaImage } from '../src/contracts.ts';
import { decodePng } from '../src/perception/ledger.ts';
import { readPartyStrip } from '../src/perception/party-strip.ts';
import { TURN_ORDER_DETAIL_MIN, turnOrderDetailInk } from '../src/perception/facts.ts';

/**
 * The party strip's danger ink, measured on the frames that decided it (2026-12-01).
 *
 * The fixture is the frame the loop refused for 1 383 ticks (\`unknown 0.20\`): the farm floor under
 * the game's low-HP vignette, the party alive, one member's HP value drawn in the game's own red. The
 * negatives are the screens that draw the same six cards with no red: a full-health 3-D view, the
 * town, and a dim chamber that is dark without being dangerous.
 */
const DANGER = new URL('../testdata/screens/2026-12-01-danger/danger-0252.png', import.meta.url);
const VIEW = new URL('../testdata/screens/2026-10-24-ffxi/view.jpg', import.meta.url);
const TOWN = new URL('../testdata/frames/town-0.jpg', import.meta.url);
const DIM_VIEW = new URL('../testdata/screens/2026-11-09-map-lit-wall/three-d-1920.jpg', import.meta.url);
/**
 * The chest flow's own frames: no party strip at all (the lid animation, the QTE bar). The live run of
 * 2026-12-01 00:29 took a licence on a frame like these and opened nothing.
 */
const CHEST_OPEN = new URL('../testdata/chest/2026-10-24-live-qte/open-04.jpg', import.meta.url);
const CHEST_OPEN_0 = new URL('../testdata/chest/2026-10-24-live-qte/open-00.jpg', import.meta.url);
const CHEST_QTE = new URL('../testdata/chest/2026-10-24-live-qte/qte-00.jpg', import.meta.url);

async function pngImage(url: URL): Promise<RgbaImage> {
  const bytes = await readFile(url);
  const image = decodePng(bytes);
  return { data: image.data, width: image.width, height: image.height };
}

async function jpegImage(url: URL): Promise<RgbaImage> {
  const bytes = await readFile(url);
  const decoded = jpeg.decode(bytes, { useTArray: true });
  return { data: new Uint8Array(decoded.data), width: decoded.width, height: decoded.height };
}

/** The same frame at a lower exposure: the overlay's own effect on a screen-space read. */
function dimmed(image: RgbaImage, gain: number): RgbaImage {
  const data = new Uint8Array(image.data.length);
  for (let offset = 0; offset < image.data.length; offset += 4) {
    data[offset] = Math.round(image.data[offset]! * gain);
    data[offset + 1] = Math.round(image.data[offset + 1]! * gain);
    data[offset + 2] = Math.round(image.data[offset + 2]! * gain);
    data[offset + 3] = image.data[offset + 3]!;
  }
  return { data, width: image.width, height: image.height };
}

/** A copy a test may paint on. */
function copyOf(image: RgbaImage): RgbaImage {
  return { data: Uint8Array.from(image.data), width: image.width, height: image.height };
}

describe('the party strip', () => {
  it('reads the danger ink on the recorded low-HP frame', async () => {
    expect(readPartyStrip(await pngImage(DANGER))).toBe(true);
  });

  it('reads no danger on a full-health 3-D view', async () => {
    // The same six cards at full health, the same screen: the read keys on the ink, not the screen.
    expect(readPartyStrip(await jpegImage(VIEW))).toBe(false);
  });

  it('reads no danger on the town, which draws the same six cards', async () => {
    // The strip is not a dungeon claim (the town draws it too), so it can never be a heal licence on
    // its own: only the danger ink is.
    expect(readPartyStrip(await jpegImage(TOWN))).toBe(false);
  });

  it('reads no danger on a dark 3-D view: dark is not dangerous', async () => {
    // A chamber lit only by a wall's glow reads luma like the vignette's corners; a full party does
    // not carry the red, so a read that keyed on darkness would heal here for nothing.
    expect(readPartyStrip(await jpegImage(DIM_VIEW))).toBe(false);
  });

  it('still reads the danger on the same frame at 60 % exposure', async () => {
    // The chromaticity is a ratio, so the overlay cannot hide the mark it makes: the failure this
    // pins is a threshold on the raw channel values, which the vignette defeats (the minimap arrow
    // reads 36 px on a normal view and 0 here for exactly that reason).
    const frame = await pngImage(DANGER);
    expect(readPartyStrip(dimmed(frame, 0.6))).toBe(true);
  });

  it('refuses a chest frame that draws no strip: the six bands are not the strip', async () => {
    // Measured: the six cards of a real strip are one dark, neutral panel - five pale digits and the
    // marked one (fixture: 0.290 with the other five at 0.046-0.069). A chest lid has no panel, and its
    // glow happens to sit warm in two of the six rects (0.121 and 0.120 against four cold ones at
    // -0.12): the first cut read that as danger and the loop started a heal on the lid animation
    // (2026-12-01 00:29), whose card tap opened nothing.
    expect(readPartyStrip(await jpegImage(CHEST_OPEN))).toBe(false);
  });

  it('refuses the chest opening and the QTE bar', async () => {
    expect(readPartyStrip(await jpegImage(CHEST_OPEN_0))).toBe(false);
    expect(readPartyStrip(await jpegImage(CHEST_QTE))).toBe(false);
  });

  it('refuses the licence when a battle column is drawn over the strip', async () => {
    // A dimmed battle draws the same six cards, and a hurt member's HP is red there too. The battle's
    // turn-order column is a *contrast* fact (invariant to the overlay), so it is the guard: a frame
    // that is a battle is not the farm view a heal may be started from blind.
    const frame = copyOf(await pngImage(DANGER));
    for (let y = 40; y < 400; y += 1) {
      for (let x = 0; x < 180; x += 1) {
        // 4-px squares: every 8-px block the detail measure reads holds both values.
        const value = (Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0 ? 10 : 245;
        const offset = (y * frame.width + x) * 4;
        frame.data[offset] = value;
        frame.data[offset + 1] = value;
        frame.data[offset + 2] = value;
      }
    }
    expect(turnOrderDetailInk(frame)).toBeGreaterThanOrEqual(TURN_ORDER_DETAIL_MIN);
    expect(readPartyStrip(frame)).toBe(false);
  });
});
