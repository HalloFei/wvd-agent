/**
 * The party wipe: the **full revival** screen, 再起之火 (operator, 2026-12-01).
 *
 * When every member is down the game does not raise the single-member revive QTE — it raises this
 * screen: a deep-red field, one row of **lit flames** at the top counting the remaining 再起之火
 * charges, a **再起** row in a white outline and **接受死亡** below it. Before this name the frame was
 * `unknown` at 0.80/0.20 and the loop paced on it until the stall clock stopped the segment
 * (2026-12-01 22:42, run `2026-12-01-soak-99`).
 *
 * The measurements are on `testdata/revive-full/2026-12-01-sweep/` (three consecutive live frames,
 * 1920x1080, identical -> static) and recorded box by box in its `frames.json`:
 *
 * - **the red field** — rgb(88,11,1) at (100,100), rgb(135,13,0) at (1800,900): red is at least twice
 *   each of green and blue across **~93 %** of the frame. Every other recorded screen is grey, blue or
 *   brown; none is a red field.
 * - **接受死亡** — its text sits at (915,573)-(1003,593), band x 0.46-0.54, y 0.525-0.555: **7.1-7.7 %**
 *   of that band is a lit label, and **0.0 %** on both recorded battle frames (the revive QTE and the
 *   command phase). This is the row that stays lit when 再起 is greyed out, so it is the one that keeps
 *   the screen nameable in the unrecorded 0-charge state.
 * - **再起's white outline** — (696,484)-(1222,529), band x 0.34-0.66, y 0.44-0.50: only **0.53 %** of it
 *   is near-white, because the outline is one thin line. It is **not** a witness: the main character's
 *   death scene (`testdata/revive-full/2026-12-02-main-character-death/frame.jpg`, "DragonSlayer死亡"
 *   in white on the same red field) measures 0.65 % on that band — more than the wipe's own 再起 row —
 *   so an outline test names a death scene a wipe. Only the 接受死亡 row separates them.
 * - **the charges** — three lit flames, y 46-88, x centres 874.5 / 959 / 1043.5, pitch 84.5 px: pixels
 *   with g > 190, r > 150, b < 130 cluster in columns and are counted. The **0-charge state is not
 *   recorded**; the rule therefore names the screen from the red field and *either* label row, and
 *   reports 0 charges rather than refusing the name.
 *
 * Both tests are **fractions of their window**, so the same rule holds at 1920 and at the 1280
 * escalation snapshot.
 *
 * ## Order (who reads this, and when)
 *
 * Registered **last** in `reader-set.ts`: it is a full-screen modal and every screen above it must win
 * first. A frame named here is never handed to a chest, map or battle branch: the World's branch for
 * it returns before any other action is considered (see `world.ts`).
 */
import type { Frame, Observation, Perceiver, RgbaImage } from '../contracts.ts';

/** Sample every 4th pixel: every rule below is a fraction of its window, not a template. */
const SAMPLE_STRIDE = 4;
/** Fraction of the frame that must be the wipe's red field. Measured 0.90 and 0.98 on the wipe, 0.035 on both battle frames. */
export const WIPE_RED_MIN = 0.55;
/** Fraction of the 再起 row's band that must be near-white: its one-line outline plus its label. Measured 0.0053. */
export const WIPE_RISE_ROW_MIN = 0.004;
/** Fraction of the 接受死亡 row's band that must be a lit label. Measured 0.071-0.077; 0.0 on both battle frames. */
export const WIPE_ACCEPT_ROW_MIN = 0.02;
/** A lit flame pixel: the yellow-green of the charges, not the red field under it. */
const FLAME_LIT_G = 190;
const FLAME_LIT_R = 150;
const FLAME_LIT_B = 130;
/** Two flames are one when the gap between their lit columns is at most this fraction of the width. */
const CLUSTER_GAP_FRACTION = 0.004;
/** A cluster narrower than this fraction of the width is a glow, not a flame (a flame is ~38 px at 1920). */
const CLUSTER_MIN_FRACTION = 0.008;

export interface PartyWipeFacts {
  /** Fraction of the frame that is the wipe's red field. */
  readonly red: number;
  /** Fraction of the 再起 row's band that is near-white. */
  readonly riseRow: number;
  /** Fraction of the 接受死亡 row's band that is a lit label. */
  readonly acceptRow: number;
  /** Lit flames in the counter band: the remaining 再起之火 charges, 0..3. */
  readonly charges: number;
}

/** The red field and one of the two label rows: the screen, whatever the charge count reads. */
export function isPartyWipe(facts: PartyWipeFacts): boolean {
  // **接受死亡 is the only witness.** 再起's thin outline cannot be one: the main character's death
  // scene ("<name>死亡" in white on the same red field) measured 0.0065 on that band, *above* the 再起
  // row's own 0.0053 — so the outline test names a death scene a wipe. 接受死亡 is 0.0 there and 0.071+
  // here, and it stays lit when 再起 is greyed out, so it is also the witness that survives 0 charges.
  return facts.red >= WIPE_RED_MIN && facts.acceptRow >= WIPE_ACCEPT_ROW_MIN;
}

export function partyWipeFacts(image: RgbaImage): PartyWipeFacts {
  const { data, width, height } = image;
  const at = (x: number, y: number): readonly [number, number, number] => {
    const offset = (y * width + x) * 4;
    return [data[offset] ?? 0, data[offset + 1] ?? 0, data[offset + 2] ?? 0];
  };
  const window = (x0: number, x1: number, y0: number, y1: number, test: (r: number, g: number, b: number) => boolean): number => {
    let hits = 0;
    let total = 0;
    for (let y = y0; y < y1; y += SAMPLE_STRIDE) {
      for (let x = x0; x < x1; x += SAMPLE_STRIDE) {
        const [r, g, b] = at(x, y);
        if (test(r, g, b)) hits += 1;
        total += 1;
      }
    }
    return total === 0 ? 0 : hits / total;
  };
  const nearWhite = (r: number, g: number, b: number): boolean => r > 150 && g > 150 && b > 150;
  const redField = (r: number, g: number, b: number): boolean => r > 50 && r >= 2 * g && r >= 2 * b;

  const red = window(0, width, 0, height, redField);
  const riseRow = window(
    Math.floor(width * 0.34), Math.ceil(width * 0.66),
    Math.floor(height * 0.44), Math.ceil(height * 0.50),
    nearWhite,
  );
  const acceptRow = window(
    Math.floor(width * 0.46), Math.ceil(width * 0.54),
    Math.floor(height * 0.525), Math.ceil(height * 0.555),
    nearWhite,
  );

  // The charges: columns in the top band that carry a lit flame pixel, clustered left to right.
  const bandX0 = Math.floor(width * 0.40);
  const bandX1 = Math.ceil(width * 0.60);
  const bandY0 = Math.floor(height * 0.030);
  const bandY1 = Math.ceil(height * 0.095);
  const litColumns: number[] = [];
  for (let x = bandX0; x < bandX1; x += 1) {
    for (let y = bandY0; y < bandY1; y += 1) {
      const [r, g, b] = at(x, y);
      if (g > FLAME_LIT_G && r > FLAME_LIT_R && b < FLAME_LIT_B) { litColumns.push(x); break; }
    }
  }
  const gap = Math.max(2, Math.round(width * CLUSTER_GAP_FRACTION));
  const minWidth = Math.max(2, Math.round(width * CLUSTER_MIN_FRACTION));
  let charges = 0;
  let runStart: number | null = null;
  let runEnd = 0;
  for (const x of litColumns) {
    if (runStart === null) { runStart = x; runEnd = x; continue; }
    if (x - runEnd <= gap) { runEnd = x; continue; }
    if (runEnd - runStart + 1 >= minWidth) charges += 1;
    runStart = x;
    runEnd = x;
  }
  if (runStart !== null && runEnd - runStart + 1 >= minWidth) charges += 1;

  return { red, riseRow, acceptRow, charges };
}

export class PartyWipePerceiver implements Perceiver {
  async observe(frame: Frame): Promise<Observation> {
    const unknown: Observation = { screen: 'unknown', atMs: frame.atMs, confidence: 0 };
    let image: RgbaImage;
    try {
      image = await frame.toRgba();
    } catch {
      return unknown;
    }
    if (image.width < 64 || image.height < 64) return unknown;
    const facts = partyWipeFacts(image);
    if (!isPartyWipe(facts)) return unknown;
    return { screen: 'party-wipe', atMs: frame.atMs, confidence: 0.9 };
  }
}
