/**
 * The cheap facts one frame offers about its own screen.
 *
 * Six measurements, each the smallest rect that answers its question, taken once per frame so that
 * every perceiver reads the same numbers instead of re-deriving them: the minimap's arrow, the
 * centred title band's ink, the ink in the two battle-button windows, the battle's turn-order column,
 * and the town's shop band.
 * They are geometry of the 1920×1080 client (contracts §0.5): another size carries none of them,
 * and a recogniser that needs its own rects refuses that frame on its own.
 *
 * The meaning of each fact — which screens it supports and which it makes impossible — is
 * `screens.ts`'s table, not this module's.
 */
import type { RgbaImage } from '../contracts.ts';
import { MINIMAP_ARROW_MIN, minimapArrowInk } from './minimap.ts';
import { TITLE_BAR_INK_MIN, titleBarInk } from './map.ts';

const REFERENCE_WIDTH = 1920;
const REFERENCE_HEIGHT = 1080;

/** Centre of the 倍速 button and of the 自动 button, client pixels (measured on the live game). */
export const SPEED_BUTTON = { x: 691, y: 708 } as const;
export const AUTO_BUTTON = { x: 1231, y: 708 } as const;
/** Half-window: 30 px holds an icon and its ring where the battle draws one. */
export const WINDOW_RADIUS = 30;
/** Near-white ink. */
const INK_LUMA = 200;

/**
 * Both battle windows at or above this: the battle HUD is drawn. Measured 2026-10-25 over five
 * battle frames 0.0086–0.0314 on the speed window and 0.0107–0.0153 on the auto window; the highest
 * non-battle on either window is the FFXI map's 0.0374 on auto, which the title band rules out.
 */
export const BUTTON_INK_MIN = 0.004;
/** Both windows above this are strong evidence, rather than merely present. */
export const BUTTON_INK_STRONG = 0.008;

/**
 * The battle's turn-order column: the band down the left edge where a battle draws its ACTIVE name bar
 * and the stack of portrait cards, and where every other screen draws scenery. It is the anchor the
 * two button windows cannot provide — a bright page (the harken's obelisk glow) lights both windows
 * with no battle drawn at all (live 2026-11-11 00:21:11).
 *
 * The measurement is detail, not brightness: the band is cut into 8x8 blocks and a block counts when
 * its luma standard deviation clears `DETAIL_STD_MIN`. A stack of cards draws edges and faces - high
 * local contrast; a wall of rock, a sky and a glowing pillar are smooth gradients. Measured 2026-11-11
 * over 1920x1080 frames (px of detail; the floor is 3 000):
 *
 * | frame | detail px |
 * | --- | --- |
 * | the five committed battle frames, both HUD layouts | 4 672-5 696 |
 * | four battle frames saved during runs | 4 992-6 656 |
 * | the harken's blessing page and floor list | **0** |
 * | the map whose walls light the windows, the town, the 3-D view | **0** |
 * | the revive QTE, the Dungeon Select list, the inn view | 0-128 |
 * | the chest opener panel, the battle's skill panel | 768, 5 824 |
 *
 * The skill panel and the opener clear the floor and are *not* battles: their button windows do not
 * both light, which is the other half of the gate. The floor sits 3.9x above the highest non-battle
 * screen (768) and 1.55x below the lowest battle (4 672).
 */
export const TURN_ORDER_DETAIL_MIN = 3_000;

/** The band the turn-order column occupies, client pixels: the name bar and the card stack. */
const TURN_ORDER_BAND = { x: 0, y: 40, width: 180, height: 360 } as const;
/** Detail is measured on 8x8 blocks: big enough to hold a card edge, small enough to sit between two. */
const DETAIL_BLOCK = 8;
/** A block whose luma varies this much carries drawn detail, not scenery (measured 2026-11-11). */
const DETAIL_STD_MIN = 22;

/**
 * The town's shop band: the eight facility glyphs (冒险者公会, 寺院, 郊外, 荒屋, 旅店, 打铁铺, 宝石商,
 * 道具店) and the street behind them. A battle draws its 倍速 and 自动 toggles over a dim dungeon scene;
 * the town draws these ivory glyphs there instead, and the two windows alone do not say which.
 */
const SHOP_BAND = { x: 650, y: 280, width: 600, height: 360 } as const;
/** Ivory ink: the glyphs are pale warm white, the gold sky behind them is not (its saturation is 80+). */
const SHOP_INK_LUMA = 150;
const SHOP_INK_SAT = 45;
/** A glyph's stroke carries its own dark outline this close to it; a bright *surface* has none. */
const SHOP_STROKE_DARK = 90;
const SHOP_STROKE_RADIUS = 2;

/**
 * At or above this the band carries drawn glyphs, and the frame's mid band is the town's, not the
 * battle's. Measured 2026-11-07 on the 1920×1080 corpus with `shopBandInk`:
 *
 * | frame | shop-band ink px |
 * | --- | --- |
 * | `2026-11-07-town-live/town-1920.jpg` (the live town of this ticket) | 2 942 |
 * | `testdata/frames/town-*.jpg` (the six committed town frames) | 1 933–2 166 |
 * | battles: the five command-phase frames, the two FFXI-era ones, the revive QTE | 2–436 |
 * | the 3-D view, with its menu legend | 0–799 |
 * | the opener panel and the chest QTE | 142–452 |
 * | dungeon maps, Dungeon Select, the inn dialogs | 374–5 717 |
 *
 * The floor sits 2.3× above the highest battle (436) and 1.9× below the lowest town frame (1 933).
 * It is **not** evidence that the frame is the town: a map, the Dungeon Select list or the inn dialog
 * draws its own text in the same band and clears the floor too. It says the battle HUD's mid band is
 * the one screen that is dark there, which is what `screens.ts` needs to keep the town off the battle.
 */
export const SHOP_BAND_INK_MIN = 1_000;

export interface FrameFacts {
  /** The minimap arrow's pixel count in the corner (`minimap.ts`). */
  readonly minimapArrowPx: number;
  /** The centred title band's **text** ink (`map.ts` G4): a bright stroke with its own dark gap. */
  readonly titleBarInkPx: number;
  /** Near-white ink in the 60×60 speed window. */
  readonly speedInk: number;
  /** Near-white ink in the 60×60 auto window. */
  readonly autoInk: number;
  /** Ivory glyph ink in the town's shop band (`shopBandInk`): a battle is dark there. */
  readonly shopBandInkPx: number;
  /** Detail px in the battle's turn-order column (`turnOrderDetailInk`): a page has none. */
  readonly turnOrderDetailPx: number;
}

/** A frame the fixed rects were not measured at: every fact is absent, so nothing is ruled out. */
export const NO_FACTS: FrameFacts = {
  minimapArrowPx: 0,
  titleBarInkPx: 0,
  speedInk: 0,
  autoInk: 0,
  shopBandInkPx: 0,
  turnOrderDetailPx: 0,
};

export function readFacts(image: RgbaImage): FrameFacts {
  if (image.width !== REFERENCE_WIDTH || image.height !== REFERENCE_HEIGHT) return NO_FACTS;
  return {
    minimapArrowPx: minimapArrowInk(image),
    titleBarInkPx: titleBarInk(image),
    speedInk: inkFraction(image, SPEED_BUTTON),
    autoInk: inkFraction(image, AUTO_BUTTON),
    shopBandInkPx: shopBandInk(image),
    turnOrderDetailPx: turnOrderDetailInk(image),
  };
}

/** Thresholds re-exported so a reader of the table does not import two modules to learn them. */
export { MINIMAP_ARROW_MIN, TITLE_BAR_INK_MIN };

/**
 * Ivory ink px in the town's shop band: bright, low-saturation pixels that sit within
 * `SHOP_STROKE_RADIUS` of a dark pixel up, down, left or right. A glyph — the town's shop labels and
 * their icons — passes; the gold sky (saturation 80+) and a flat bright surface do not. Measured
 * 2026-11-07: 2 942 on the live town, 1 933–2 166 on the six committed town frames, 2–436 on the
 * five command-phase battle frames and the two FFXI-era ones (the battle's band is the dim dungeon,
 * with only its torch flames bright there). One pass over the band; the stroke test reads four
 * neighbours and only for pixels that are already bright.
 */
export function shopBandInk(image: RgbaImage): number {
  const { data, width, height } = image;
  const x0 = Math.max(0, SHOP_BAND.x);
  const y0 = Math.max(0, SHOP_BAND.y);
  const x1 = Math.min(width, SHOP_BAND.x + SHOP_BAND.width);
  const y1 = Math.min(height, SHOP_BAND.y + SHOP_BAND.height);
  let ink = 0;
  for (let y = y0; y < y1; y += 1) {
    const row = y * width;
    for (let x = x0; x < x1; x += 1) {
      const offset = (row + x) * 4;
      const luma = (data[offset]! * 299 + data[offset + 1]! * 587 + data[offset + 2]! * 114) / 1000;
      if (luma <= SHOP_INK_LUMA) continue;
      const sat = Math.max(data[offset]!, data[offset + 1]!, data[offset + 2]!)
        - Math.min(data[offset]!, data[offset + 1]!, data[offset + 2]!);
      if (sat > SHOP_INK_SAT) continue;
      if (darkAround(data, width, height, x, y)) ink += 1;
    }
  }
  return ink;
}

/**
 * Detail px in the battle's turn-order column: the count of 8x8 blocks in `TURN_ORDER_BAND` whose luma
 * standard deviation clears `DETAIL_STD_MIN`, times 64. One pass over a 180x360 band.
 */
export function turnOrderDetailInk(image: RgbaImage): number {
  const { data, width, height } = image;
  const x1 = Math.min(TURN_ORDER_BAND.x + TURN_ORDER_BAND.width, width);
  const y1 = Math.min(TURN_ORDER_BAND.y + TURN_ORDER_BAND.height, height);
  let busy = 0;
  for (let y = TURN_ORDER_BAND.y; y + DETAIL_BLOCK <= y1; y += DETAIL_BLOCK) {
    for (let x = TURN_ORDER_BAND.x; x + DETAIL_BLOCK <= x1; x += DETAIL_BLOCK) {
      let sum = 0;
      let sum2 = 0;
      for (let dy = 0; dy < DETAIL_BLOCK; dy += 1) {
        const row = (y + dy) * width;
        for (let dx = 0; dx < DETAIL_BLOCK; dx += 1) {
          const offset = (row + x + dx) * 4;
          const value = (data[offset]! * 299 + data[offset + 1]! * 587 + data[offset + 2]! * 114) / 1000;
          sum += value;
          sum2 += value * value;
        }
      }
      const mean = sum / (DETAIL_BLOCK * DETAIL_BLOCK);
      const variance = sum2 / (DETAIL_BLOCK * DETAIL_BLOCK) - mean * mean;
      if (variance > DETAIL_STD_MIN * DETAIL_STD_MIN) busy += 1;
    }
  }
  return busy * DETAIL_BLOCK * DETAIL_BLOCK;
}

/** Whether the pixel `SHOP_STROKE_RADIUS` away in one of the four directions is a glyph's outline. */
function darkAround(data: Uint8Array, width: number, height: number, x: number, y: number): boolean {
  const r = SHOP_STROKE_RADIUS;
  for (const [dx, dy] of [[-r, 0], [r, 0], [0, -r], [0, r]] as const) {
    const xx = x + dx;
    const yy = y + dy;
    if (xx < 0 || xx >= width || yy < 0 || yy >= height) continue;
    const offset = (yy * width + xx) * 4;
    const luma = (data[offset]! * 299 + data[offset + 1]! * 587 + data[offset + 2]! * 114) / 1000;
    if (luma < SHOP_STROKE_DARK) return true;
  }
  return false;
}

function inkFraction(image: RgbaImage, centre: { x: number; y: number }): number {
  const { data, width } = image;
  let lit = 0;
  let total = 0;
  for (let y = centre.y - WINDOW_RADIUS; y <= centre.y + WINDOW_RADIUS; y += 1) {
    const row = y * width;
    for (let x = centre.x - WINDOW_RADIUS; x <= centre.x + WINDOW_RADIUS; x += 1) {
      const offset = (row + x) * 4;
      const luma = ((data[offset]! * 299 + data[offset + 1]! * 587 + data[offset + 2]! * 114) / 1000) | 0;
      if (luma > INK_LUMA) lit += 1;
      total += 1;
    }
  }
  return lit / total;
}
