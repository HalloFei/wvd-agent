/**
 * How **gold** a square of the frame is: the mean of `max(r, g) − b` over a window centred on a point.
 *
 * This is the one measurement the game's toggles share (battle module, 2026-11-03): a toggle that is on
 * is drawn gold and scores 39.5–56.4, one that is off is drawn white or grey and scores 1.0–2.3, so a
 * floor of 20 separates them with a wide margin on both sides. Colour, not shape, is what carries the
 * state — which is why it survives the small, dim, anti-aliased control labels the shape matcher cannot.
 */
import type { Point, RgbaImage } from '../contracts.ts';

/** Half the window's side: the toggles are measured in 61×61 boxes. */
export const WARMTH_RADIUS = 30;

/** Mean of `max(r, g) − b` over the window; 0 for a neutral grey, high for gold. */
export function warmthIn(image: RgbaImage, centre: Point, radius = WARMTH_RADIUS): number {
  const { data, width } = image;
  let sum = 0;
  let count = 0;
  for (let y = centre.y - radius; y <= centre.y + radius; y += 1) {
    if (y < 0 || y >= image.height) continue;
    const row = y * width;
    for (let x = centre.x - radius; x <= centre.x + radius; x += 1) {
      if (x < 0 || x >= width) continue;
      const offset = (row + x) * 4;
      sum += Math.max(data[offset]!, data[offset + 1]!) - data[offset + 2]!;
      count += 1;
    }
  }
  return count === 0 ? 0 : sum / count;
}
