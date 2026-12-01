/**
 * The party strip's **danger ink**: the game draws a low HP value in its own red, and that mark is
 * the only evidence the loop has on the screen the low-HP vignette makes unnameable (2026-12-01).
 *
 * Why this read and not a screen: the vignette is a **party state** (a member's HP under the game's
 * floor), not a screen of its own. It dims the whole frame - the HUD drawn over it included - so
 * every absolute brightness or colour threshold in facts.ts leaves its measured band: on the recorded
 * frame the minimap arrow reads 0 px against a floor of 8, 'dungeon' loses its only evidence, and the
 * loop answers unknown 0.20 for as long as the party stays hurt.
 *
 * The read is a **chromaticity**, (r - g) / luma over the brightest fifth of each card's HP value
 * band: a ratio, so a change of exposure cancels. Measured on the committed frames (the mean over the
 * lit pixels of each of the six cards):
 *
 * | frame | the marked card | the other five |
 * | --- | --- | --- |
 * | testdata/screens/2026-12-01-danger/danger-0252.png | **0.249** | 0.038-0.072 |
 * | testdata/screens/2026-10-24-ffxi/view.jpg (full health) | - | 0.010-0.022 |
 * | testdata/frames/town-0.jpg (the same six cards, in town) | - | 0.010-0.012 |
 *
 * The floor sits between the mark and the warmest normal card, and the same frame at 60 % exposure
 * measures the same, which is the property the absolute thresholds lack.
 *
 * Two refusals, both in the safe direction - a false no costs a stall, a false yes spends a tap on a
 * screen the loop cannot name, which is the one thing it never does:
 *
 * - the frame is not the reference size: the card rects are geometry of the 1920x1080 client;
 * - the battle's turn-order column is drawn (turnOrderDetailInk). A battle dims the same way and its
 *   hurt member's HP is red too, and the six cards of the battle's party panel sit on the same rects,
 *   so the strip alone says nothing about the screen. The column is a local-**contrast** measure, so
 *   the vignette cannot hide it (0 px on the recorded frame, 4 672-6 656 on battle frames).
 */
import type { PixelRect, RgbaImage } from '../contracts.ts';
import { TURN_ORDER_DETAIL_MIN, turnOrderDetailInk } from './facts.ts';

const REFERENCE_WIDTH = 1920;
const REFERENCE_HEIGHT = 1080;

/** The six cards of the party strip, top-left first, measured with the battle panel (2026-11-02). */
export const STRIP_CARDS: readonly PixelRect[] = [
  { x: 668, y: 829, width: 192, height: 114 },
  { x: 862, y: 829, width: 192, height: 114 },
  { x: 1_056, y: 829, width: 192, height: 114 },
  { x: 668, y: 957, width: 192, height: 114 },
  { x: 862, y: 957, width: 192, height: 114 },
  { x: 1_056, y: 957, width: 192, height: 114 },
];

/**
 * The HP value's band inside a card: below the name, right of the HP label, above MP. Relative to the
 * card, so the six rects are one measurement.
 */
const HP_VALUE = { x: 70, y: 48, width: 112, height: 22 } as const;

/** The digits are the brightest fifth of the band; the rest is the scene behind the translucent HUD. */
const LIT_FRACTION = 0.2;

/**
 * At or above this redness a card's HP value carries the game's danger mark. Measured 0.249 on the
 * recorded frame against at most 0.072 on the other five, and at most 0.022 on the full-health
 * frames.
 */
export const DANGER_REDNESS_MIN = 0.12;

/**
 * The coldest band a strip's panel may show. The panel is a dark neutral sheet; the vignette warms it,
 * it never cools it. Below this the six rects are holding scenery, not cards.
 */
const PANEL_COLD_MIN = -0.05;
/**
 * The coldest band of a strip whose party is *hurt* must also be pale enough to be the white HP digits:
 * above this every band is warm, which is a warm scene, not five white digits and one red.
 */
const PANEL_PALE_MAX = 0.1;

/**
 * Whether the party strip is drawn on this frame **and** carries the game's danger red on one of its
 * six bands.
 *
 * One answer, and it is the strip's, not the screen's: what a hurt party licenses is the caller's
 * decision (policy/danger.ts). "Drawn" is part of it — the rects are read on any 1920x1080 frame, and
 * a chest lid has no strip (2026-12-01 00:29: the first cut licensed a heal on one).
 */
export function readPartyStrip(image: RgbaImage): boolean {
  if (image.width !== REFERENCE_WIDTH || image.height !== REFERENCE_HEIGHT) return false;
  // The battle's own column first: it is the cheapest refusal and the only one that clears the tap.
  if (turnOrderDetailInk(image) >= TURN_ORDER_DETAIL_MIN) return false;
  const redness = STRIP_CARDS.map((card) => cardRedness(image, card));
  const hottest = Math.max(...redness);
  const coldest = Math.min(...redness);
  // The strip is **one panel with six bands**, and the game marks a low HP value on it: at least one
  // band is in the danger red, at least one is not, and none is cold. A scene that happens to sit in
  // the six rects (a chest lid, a battle exit) has no panel: its bands drift cold or all-warm, and it
  // is refused. Measured 2026-12-01 on the live run's own chest frames: `open-04.jpg` holds its two
  // warm spots at 0.121 and 0.120 next to four cold ones at -0.12, which the first cut took as
  // danger.
  return hottest >= DANGER_REDNESS_MIN && coldest >= PANEL_COLD_MIN && coldest <= PANEL_PALE_MAX;
}

const lumaAt = (data: Uint8Array, offset: number): number =>
  (data[offset]! * 299 + data[offset + 1]! * 587 + data[offset + 2]! * 114) / 1000;

/** (mean r - mean g) / mean luma over the card's lit HP-value pixels; 0 when the band holds none. */
function cardRedness(image: RgbaImage, card: PixelRect): number {
  const { data, width } = image;
  const x0 = card.x + HP_VALUE.x;
  const y0 = card.y + HP_VALUE.y;
  const x1 = Math.min(width, x0 + HP_VALUE.width);
  const y1 = Math.min(image.height, y0 + HP_VALUE.height);

  // The lit threshold is a percentile of this band, so it follows the frame's own exposure.
  const histogram = new Uint32Array(256);
  let total = 0;
  for (let y = y0; y < y1; y += 1) {
    const row = y * width;
    for (let x = x0; x < x1; x += 1) {
      histogram[lumaAt(data, (row + x) * 4) | 0] += 1;
      total += 1;
    }
  }
  if (total === 0) return 0;
  let seen = 0;
  let threshold = 255;
  for (let value = 0; value < 256; value += 1) {
    seen += histogram[value]!;
    if (seen >= total * (1 - LIT_FRACTION)) {
      threshold = value;
      break;
    }
  }
  // No absolute floor on purpose: an absolute floor fixes *which* pixels are lit, so a dimmed frame
  // would mix the white HP label into the red value and dilute the mark (measured at 60 % exposure:
  // 0.080 with a floor, 0.290 without). The percentile is what makes the answer exposure-free.

  let red = 0;
  let green = 0;
  let lumaSum = 0;
  let lit = 0;
  for (let y = y0; y < y1; y += 1) {
    const row = y * width;
    for (let x = x0; x < x1; x += 1) {
      const offset = (row + x) * 4;
      const luma = lumaAt(data, offset);
      if (luma < threshold) continue;
      red += data[offset]!;
      green += data[offset + 1]!;
      lumaSum += luma;
      lit += 1;
    }
  }
  if (lit === 0) return 0;
  return (red - green) / lumaSum;
}
