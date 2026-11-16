/**
 * The loot result card's AUTO control, read the way the battle module reads its own toggles.
 *
 * Operator, 2026-11-17: "like what battle module does with autobattle and multi-speed" — those two
 * buttons are read with `warmthIn` (`perception/warmth.ts`): gold when on, white/grey when off, and the
 * loop presses one only when the frame says it is off (operator rule 2026-11-03). The same measurement
 * answers this card's AUTO, which no shape matcher can: the label is 36x9 px of dim grey text (its ink
 * peaks at luma 91 on a field of 31), and the template cut from the operator's own capture scored 0.328
 * on the card against 0.395 on an unrelated map frame — no discrimination. Colour carries the state.
 *
 * The point is the measured control: (752, 879), the ink box x 732–772, y 869–889 on the 1920 client (the
 * stalled card of run 6 and the operator's off-state capture agree on it to the pixel). The screen name
 * gates the press — the World only asks on a card it has read — so this is a measurement of *state*, not
 * a blind tap at a remembered place.
 */
import type { Point, RgbaImage } from '../contracts.ts';
import { warmthIn } from './warmth.ts';

/** The control's own point on the 1920 client, measured on two captures of the card. */
export const LOOT_AUTO_AT: Point = { x: 752, y: 879 };

/**
 * The gold floor, the battle toggles' own: their windows measure 39.5–56.4 when lit and 1.0–2.3 when
 * not, so 20 sits between them with a wide margin on both sides.
 */
export const LOOT_AUTO_WARM_MIN = 20;

/** The client the point was measured at; another size answers null rather than a guess. */
const REFERENCE_WIDTH = 1920;
const REFERENCE_HEIGHT = 1080;

/**
 * Whether this card's AUTO is drawn as on, or null when the frame is not the size the point was measured
 * at. `false` is the one answer that earns a press.
 */
export function lootAutoOn(image: RgbaImage): boolean | null {
  if (image.width !== REFERENCE_WIDTH || image.height !== REFERENCE_HEIGHT) return null;
  return warmthIn(image, LOOT_AUTO_AT) >= LOOT_AUTO_WARM_MIN;
}
